import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { newMatch, applyMove, nextRound } from "./engine.mjs";
const URL=Deno.env.get("SUPABASE_URL")!, ANON=Deno.env.get("SUPABASE_ANON_KEY")!, SERVICE=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const json=(v:unknown,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{...cors,"Content-Type":"application/json"}});
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});if(req.method!=="POST")return json({error:"method_not_allowed"},405);
 let db:any=null,lockMatchId:string|null=null,startClaimed:string|null=null;
 try{
  const token=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");if(!token)return json({error:"not_authenticated"},401);
  const auth=createClient(URL,ANON,{global:{headers:{Authorization:"Bearer "+token}},auth:{persistSession:false}});
  const {data:{user},error:ue}=await auth.auth.getUser(token);if(ue||!user)return json({error:"not_authenticated"},401);
  db=createClient(URL,SERVICE,{auth:{persistSession:false,autoRefreshToken:false}});
  const [{data:sanctions,error:se},{data:profile,error:pe}]=await Promise.all([
   db.from("sanctions").select("kind,expires_at").eq("user_id",user.id),
   db.from("profiles").select("deletion_requested_at").eq("id",user.id).maybeSingle()
  ]);
  if(se)throw se;if(pe)throw pe;
  const restricted=(sanctions||[]).some((s:any)=>(!s.expires_at||new Date(s.expires_at).getTime()>Date.now())&&["suspend","ban"].includes(s.kind));
  if(restricted||profile?.deletion_requested_at)return json({error:"e_account_restricted"},403);
  const b=await req.json(),action=String(b.action||""),id=String(b.match_id||"");if(!id)return json({error:"bad_match"},400);
  const {data:m,error:me}=await db.from("matches").select("id,room_id,status,rules,public,turn_seconds").eq("id",id).single();if(me||!m)return json({error:"e_not_open"},404);
  const {data:player}=await db.from("match_players").select("seat,user_id,status").eq("match_id",id).eq("user_id",user.id).maybeSingle();if(!player||player.status!=="seated")return json({error:"e_forbidden"},403);
  const {data:roomMember}=await db.from("room_members").select("user_id").eq("room_id",m.room_id).eq("user_id",user.id).maybeSingle();if(!roomMember)return json({error:"e_forbidden"},403);
  const {data:players}=await db.from("match_players").select("seat,user_id,status").eq("match_id",id).order("seat");
  if(action==="start"){
   if(m.status!=="waiting")return json({ok:true});if(players.length!==Number(m.rules.players))return json({error:"e_seats_not_full"},409);
   const claim=await db.from("matches").update({status:"playing",public:{status:"starting"}}).eq("id",id).eq("status","waiting").select("id").maybeSingle();
   if(claim.error)throw claim.error;if(!claim.data)return json({ok:true});startClaimed=id;
   const seed=crypto.getRandomValues(new Uint32Array(1))[0],s=newMatch(m.rules,seed);
   const ins=await db.from("match_hands").upsert(s.hands.map((hand,seat)=>({match_id:id,seat,user_id:players.find(p=>p.seat===seat).user_id,hand})),{onConflict:"match_id,user_id"});if(ins.error)throw ins.error;
   const payload={seed,round:s.round,scores:s.scores,boneyard:s.boneyard,passes:s.passes,matchWinner:s.matchWinner,lastRound:s.lastRound};
   const state=await db.from("match_engine_state").upsert({match_id:id,payload,updated_at:new Date().toISOString()});if(state.error)throw state.error;
   const pub={status:s.status,turn:s.turn,chain:s.chain,ends:s.ends,scores:s.scores,handCounts:s.hands.map(h=>h.length),boneyard:s.boneyard.length,round:s.round,deadline:Date.now()+m.turn_seconds*1000,lastRound:s.lastRound,matchWinner:s.matchWinner};
   const upd=await db.from("matches").update({status:"playing",public:pub,state:null}).eq("id",id);if(upd.error)throw upd.error;startClaimed=null;return json({ok:true});
  }
  if(!["move","next_round","timeout"].includes(action))return json({error:"bad_action"},400);
  if(action==="next_round"&&m.public?.status!=="round_over")return json({error:"not_round_over"},409);
  if(action==="timeout"&&(!m.public?.deadline||Date.now()<=m.public.deadline))return json({error:"not_expired"},409);
  if(m.status==="waiting"||!m.public)return json({error:"not_playing"},409);
  if(action==="move"&&player.seat!==m.public.turn)return json({error:"e_not_your_turn"},403);
  const {data:locked,error:lockError}=await db.rpc("claim_match_action",{p_match:id,p_expected_public:m.public});
  if(lockError)throw lockError;if(!locked)return json({error:"action_in_progress"},409);lockMatchId=id;
  const [{data:hrows,error:he},{data:es,error:ee}]=await Promise.all([db.from("match_hands").select("seat,user_id,hand").eq("match_id",id),db.from("match_engine_state").select("payload").eq("match_id",id).single()]);
  if(he)throw he;if(ee||!es)throw new Error("engine_state_missing");
  const n=Number(m.rules.players),hands=Array.from({length:n},(_,i)=>hrows.find(x=>x.seat===i)?.hand||[]),st=es.payload,pub=m.public;
  const s={rules:m.rules,seed:st.seed,rngCalls:0,scores:pub.scores||st.scores,hands,boneyard:st.boneyard||[],chain:pub.chain||[],ends:pub.ends||null,turn:pub.turn,passes:st.passes||0,status:pub.status,matchWinner:pub.matchWinner??null,lastRound:pub.lastRound??null};
  let result;
  if(action==="next_round"){result=nextRound(s)}
  else if(action==="timeout"){result=applyMove(s,s.turn,{type:"pass"},true);result.forfeit=s.turn}
  else{result=applyMove(s,player.seat,b.move||{})}
  const rows=result.hands.map((hand,seat)=>({match_id:id,seat,user_id:players.find(p=>p.seat===seat).user_id,hand}));
  const saved=await db.from("match_hands").upsert(rows,{onConflict:"match_id,user_id"});if(saved.error)throw saved.error;
  const payload={seed:result.seed,round:result.round,scores:result.scores,boneyard:result.boneyard,passes:result.passes,matchWinner:result.matchWinner,lastRound:result.lastRound};
  const state=await db.from("match_engine_state").upsert({match_id:id,payload,updated_at:new Date().toISOString()});if(state.error)throw state.error;
  const deadline=result.status==="playing"?Date.now()+m.turn_seconds*1000:null;
  const nextPub={status:result.status,turn:result.turn,chain:result.chain,ends:result.ends,scores:result.scores,handCounts:result.hands.map(h=>h.length),boneyard:result.boneyard.length,round:result.round,deadline,lastRound:result.lastRound,matchWinner:result.matchWinner,forfeit:result.forfeit??null};
  const status=result.status==="playing"?"playing":result.status==="match_over"?"match_over":"round_over";
  const update=await db.from("matches").update({status,public:nextPub,state:null}).eq("id",id);if(update.error)throw update.error;
  if(status==="match_over"){const history=await db.rpc("record_match_result",{p_match:id});if(history.error)throw history.error}
  await db.rpc("release_match_action",{p_match:id});lockMatchId=null;
  return json({ok:true});
 }catch(e){console.error(e);if(lockMatchId&&db)await db.rpc("release_match_action",{p_match:lockMatchId});if(startClaimed&&db){await db.from("match_hands").delete().eq("match_id",startClaimed);await db.from("match_engine_state").delete().eq("match_id",startClaimed);await db.from("matches").update({status:"waiting",public:null,state:null}).eq("id",startClaimed).eq("public->>status","starting")}return json({error:e?.message||"server_error"},500)}
});