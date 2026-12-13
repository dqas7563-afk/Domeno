import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const URL=Deno.env.get("SUPABASE_URL")!,ANON=Deno.env.get("SUPABASE_ANON_KEY")!,SERVICE=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const DOMAIN="@ids.dominoapp.local";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const json=(v:unknown,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{...cors,"Content-Type":"application/json"}});
const valid=(u:string)=>/^[a-z0-9_]{3,20}$/.test(u);
async function hash(s:string){const b=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("")}
async function makePlayerId(admin:any){
 for(let i=0;i<20;i++){
  const n=crypto.getRandomValues(new Uint32Array(1))[0],id=String(10000000+(n%90000000));
  const {data,error}=await admin.from("profiles").select("id").eq("player_id",id).maybeSingle();
  if(error)throw error;if(!data)return id;
 }
 throw new Error("id_generation_failed");
}
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return json({error:"method_not_allowed"},405);
 try{
  const body=await req.json(),action=String(body.action||""),username=String(body.username||"").trim().toLowerCase(),password=String(body.password||"");
  if(!valid(username))return json({error:"e_invalid_username"},400);
  if(password.length<8||password.length>128)return json({error:"password_min_8"},400);
  const admin=createClient(URL,SERVICE,{auth:{persistSession:false,autoRefreshToken:false}});
  if(action==="register"){
   const ip=req.headers.get("cf-connecting-ip")||req.headers.get("x-real-ip")||"unknown";
   const {data:allowed,error:limitError}=await admin.rpc("consume_registration_attempt",{p_ip_hash:await hash(ip)});
   if(limitError)throw limitError;if(!allowed)return json({error:"rate_limited"},429);
   const {data:existing}=await admin.from("profiles").select("id").eq("username",username).maybeSingle();
   if(existing)return json({error:"e_username_taken"},409);
   const playerId=await makePlayerId(admin),email="domino-"+playerId+DOMAIN;
   const {data,error}=await admin.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{username,player_id:playerId}});
   if(error||!data.user)return json({error:error?.message||"registration_failed"},400);
   const {error:pe}=await admin.from("profiles").update({username,player_id:playerId,username_changed_at:null}).eq("id",data.user.id);
   if(pe){await admin.auth.admin.deleteUser(data.user.id);return json({error:"profile_setup_failed"},500)}
   return json({ok:true,login_id:playerId});
  }
  if(action==="upgrade"){
   const token=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
   if(!token)return json({error:"not_authenticated"},401);
   const auth=createClient(URL,ANON,{global:{headers:{Authorization:"Bearer "+token}},auth:{persistSession:false}});
   const {data:{user},error:ue}=await auth.auth.getUser(token);
   if(ue||!user)return json({error:"not_authenticated"},401);
   if(!user.is_anonymous)return json({error:"not_guest"},403);
   const {data:existing}=await admin.from("profiles").select("id").eq("username",username).neq("id",user.id).maybeSingle();
   if(existing)return json({error:"e_username_taken"},409);
   const playerId=await makePlayerId(admin),email="domino-"+playerId+DOMAIN;
   const {error}=await admin.auth.admin.updateUserById(user.id,{email,password,email_confirm:true,user_metadata:{...user.user_metadata,username,player_id:playerId}});
   if(error)return json({error:error.message},400);
   const {error:pe}=await admin.from("profiles").update({username,player_id:playerId,username_changed_at:null}).eq("id",user.id);
   if(pe)return json({error:"profile_setup_failed"},500);
   return json({ok:true,login_id:playerId});
  }
  return json({error:"bad_action"},400);
 }catch(e){console.error(e);return json({error:e?.message||"server_error"},500)}
});