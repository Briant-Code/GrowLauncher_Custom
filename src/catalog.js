import { Router } from "express";
import { pool } from "./db.js";
import { requireAuth } from "./security.js";

export const catalogRouter = Router();
const pagination = q => {
  const page = Math.max(1, Number.parseInt(q.page || "1", 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(q.per_page || "20", 10) || 20));
  return { page, limit, offset: (page - 1) * limit };
};

const creatorFrom = r => ({
  bio: r.bio || "", created_at: r.created_at, email: "", id: Number(r.id),
  motto: r.motto || "", name: r.display_name, profile_url: r.profile_url || "",
  role: r.role, scripts: Number(r.script_count || 0),
  total_downloads: Number(r.total_downloads || 0),
  total_likes_received: Number(r.likes_received || 0)
});
const creatorBase = `
  SELECT u.id,u.bio,u.created_at,u.motto,u.display_name,u.profile_url,u.role,
    COUNT(DISTINCT s.id)::int script_count,
    COALESCE((SELECT SUM(s2.downloads) FROM scripts s2 WHERE s2.creator_id=u.id AND s2.visibility='public' AND s2.status='approved'),0)::bigint total_downloads,
    COUNT(l.user_id)::int likes_received
  FROM app_users u
  LEFT JOIN scripts s ON s.creator_id=u.id AND s.visibility='public' AND s.status='approved'
  LEFT JOIN script_likes l ON l.script_id=s.id
`;

catalogRouter.get("/creators", async (req,res) => {
  try {
    const {page,limit,offset}=pagination(req.query);
    const q=String(req.query.search||"").trim().slice(0,100);
    const where=q ? "WHERE u.display_name ILIKE $1 OR u.username ILIKE $1" : "";
    const args=q ? [`%${q}%`] : [];
    const [count,rows]=await Promise.all([
      pool.query(`SELECT COUNT(*)::int total FROM app_users u ${where}`,args),
      pool.query(`${creatorBase} ${where} GROUP BY u.id ORDER BY script_count DESC,total_downloads DESC,u.created_at DESC LIMIT $${args.length+1} OFFSET $${args.length+2}`,[...args,limit,offset])
    ]);
    const total=count.rows[0].total;
    res.json({current_page:page,data:rows.rows.map(creatorFrom),last_page:Math.max(1,Math.ceil(total/limit)),total});
  } catch(e) { console.error("creators:",e.message); res.status(500).json({success:false,message:"Gagal memuat creator"}); }
});
catalogRouter.get("/creators/popular", async (_req,res) => {
  try {
    const r=await pool.query(`${creatorBase} GROUP BY u.id ORDER BY likes_received DESC,total_downloads DESC,script_count DESC LIMIT 20`);
    res.json(r.rows.map(creatorFrom));
  } catch(e) { console.error("popular creators:",e.message); res.status(500).json({success:false,message:"Gagal memuat creator populer"}); }
});
catalogRouter.get("/creators/:id", async (req,res) => {
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<1) return res.status(400).json({success:false,message:"ID creator tidak valid"});
  try {
    const r=await pool.query(`${creatorBase} WHERE u.id=$1 GROUP BY u.id`,[id]);
    if(!r.rowCount) return res.status(404).json({success:false,message:"Creator tidak ditemukan"});
    res.json({success:true,creator:creatorFrom(r.rows[0])});
  } catch(e) { console.error("creator detail:",e.message); res.status(500).json({success:false,message:"Gagal memuat creator"}); }
});

const scriptBase=`
 SELECT s.id,s.creator_id,s.title,s.description,s.tag,s.encrypt_mode,s.visibility,s.status,
 s.file_path,s.preview_source,s.downloads,s.created_at,s.updated_at,
 u.display_name creator_name,u.bio creator_bio,u.motto creator_motto,
 u.profile_url creator_profile_url,u.role creator_role,u.created_at creator_created_at,
 COUNT(DISTINCT l.user_id)::int likes_count
 FROM scripts s JOIN app_users u ON u.id=s.creator_id
 LEFT JOIN script_likes l ON l.script_id=s.id
`;
const scriptFrom=r=>({
 created_at:r.created_at,
 creator:{bio:r.creator_bio||"",created_at:r.creator_created_at,email:"",id:Number(r.creator_id),motto:r.creator_motto||"",name:r.creator_name,profile_url:r.creator_profile_url||"",role:r.creator_role,scripts:0,total_downloads:0,total_likes_received:0},
 creator_id:Number(r.creator_id),description:r.description||"",downloads:Number(r.downloads||0),
 encrypt_mode:r.encrypt_mode||"none",file_path:r.file_path||"",id:Number(r.id),
 isEncrypted:!["","none","false","0"].includes(String(r.encrypt_mode||"").toLowerCase()),
 is_liked:false,is_owned:false,is_pending:r.status==="pending",likes_count:Number(r.likes_count||0),
 preview_source:r.preview_source||"",status:r.status,tag:r.tag||"",title:r.title,updated_at:r.updated_at,visibility:r.visibility
});

catalogRouter.get("/scripts", async (req,res)=>{
 try {
  const {page,limit,offset}=pagination(req.query),args=[],filters=["s.visibility='public'","s.status='approved'"];
  const search=String(req.query.search||"").trim().slice(0,100),tag=String(req.query.tag||"").trim().slice(0,60),creator=Number(req.query.creator_id);
  if(search){args.push(`%${search}%`);filters.push(`(s.title ILIKE $${args.length} OR s.description ILIKE $${args.length})`);}
  if(tag){args.push(tag);filters.push(`s.tag ILIKE $${args.length}`);}
  if(Number.isSafeInteger(creator)&&creator>0){args.push(creator);filters.push(`s.creator_id=$${args.length}`);}
  const where=filters.join(" AND ");
  const [count,rows]=await Promise.all([
   pool.query(`SELECT COUNT(*)::int total FROM scripts s WHERE ${where}`,args),
   pool.query(`${scriptBase} WHERE ${where} GROUP BY s.id,u.id ORDER BY s.created_at DESC LIMIT $${args.length+1} OFFSET $${args.length+2}`,[...args,limit,offset])
  ]);
  const total=count.rows[0].total;
  res.json({current_page:page,data:rows.rows.map(scriptFrom),last_page:Math.max(1,Math.ceil(total/limit)),total});
 } catch(e){console.error("scripts:",e.message);res.status(500).json({success:false,message:"Gagal memuat scripts"});}
});
catalogRouter.get("/scripts/popular",async(_req,res)=>{
 try{const r=await pool.query(`${scriptBase} WHERE s.visibility='public' AND s.status='approved' GROUP BY s.id,u.id ORDER BY likes_count DESC,s.downloads DESC,s.created_at DESC LIMIT 20`);res.json(r.rows.map(scriptFrom));}
 catch(e){console.error("popular scripts:",e.message);res.status(500).json({success:false,message:"Gagal memuat scripts populer"});}
});
catalogRouter.get("/scripts/:id",async(req,res)=>{
 const id=Number(req.params.id);
 if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({success:false,message:"ID script tidak valid"});
 try{const r=await pool.query(`${scriptBase} WHERE s.id=$1 AND s.visibility='public' AND s.status='approved' GROUP BY s.id,u.id`,[id]);if(!r.rowCount)return res.status(404).json({success:false,message:"Script tidak ditemukan"});res.json({success:true,script:scriptFrom(r.rows[0])});}
 catch(e){console.error("script detail:",e.message);res.status(500).json({success:false,message:"Gagal memuat script"});}
});
catalogRouter.post("/scripts/:id/like",requireAuth,async(req,res)=>{
 const id=Number(req.params.id);
 if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({success:false,message:"ID script tidak valid"});
 const c=await pool.connect();
 try{
  await c.query("BEGIN");
  const s=await c.query("SELECT id FROM scripts WHERE id=$1 AND visibility='public' AND status='approved' FOR UPDATE",[id]);
  if(!s.rowCount){await c.query("ROLLBACK");return res.status(404).json({success:false,message:"Script tidak ditemukan"});}
  const exists=await c.query("SELECT 1 FROM script_likes WHERE script_id=$1 AND user_id=$2",[id,req.auth.sub]);
  if(exists.rowCount)await c.query("DELETE FROM script_likes WHERE script_id=$1 AND user_id=$2",[id,req.auth.sub]);
  else await c.query("INSERT INTO script_likes(script_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[id,req.auth.sub]);
  const n=await c.query("SELECT COUNT(*)::int count FROM script_likes WHERE script_id=$1",[id]);
  await c.query("COMMIT");res.json({success:true,is_liked:!exists.rowCount,likes_count:n.rows[0].count});
 }catch(e){await c.query("ROLLBACK");console.error("script like:",e.message);res.status(500).json({success:false,message:"Gagal memperbarui like"});}
 finally{c.release();}
});
catalogRouter.delete("/scripts/:id",requireAuth,async(req,res)=>{
 const id=Number(req.params.id);
 if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({success:false,message:"ID script tidak valid"});
 try{const r=await pool.query("DELETE FROM scripts WHERE id=$1 AND (creator_id=$2 OR $3='admin') RETURNING id",[id,req.auth.sub,req.auth.role]);if(!r.rowCount)return res.status(404).json({success:false,message:"Script tidak ditemukan atau bukan milik akun ini"});res.json({success:true,message:"Script dihapus"});}
 catch(e){console.error("script delete:",e.message);res.status(500).json({success:false,message:"Gagal menghapus script"});}
});
