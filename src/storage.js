import { Router } from "express";
import multer from "multer";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { pool } from "./db.js";
import { requireAuth } from "./security.js";

export const storageRouter = Router();
const bucket = process.env.S3_BUCKET;
const s3 = new S3Client({
  region: process.env.S3_REGION || "auto",
  endpoint: process.env.S3_ENDPOINT,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID || "",
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || ""
  }
});
const ready = () => Boolean(bucket && process.env.S3_ENDPOINT && process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    cb(null, [".lua", ".txt", ".js", ".json"].includes(ext));
  }
});

function safeFileName(name) {
  const ext = path.extname(name || "").toLowerCase();
  return [".lua", ".txt", ".js", ".json"].includes(ext) ? ext : ".lua";
}

async function streamObject(res, key, filename) {
  const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  res.setHeader("Content-Type", object.ContentType || "text/plain; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${String(filename || "script.lua").replace(/["\\\\\r\n]/g, "_")}"`);
  if (object.ContentLength) res.setHeader("Content-Length", String(object.ContentLength));
  object.Body.pipe(res);
}

storageRouter.post("/scripts", requireAuth, (req, res, next) => {
  if (!ready()) return res.status(503).json({ success: false, message: "Object storage belum siap." });
  upload.any()(req, res, error => { if (error) return next(error); req.file = Array.isArray(req.files) ? req.files[0] : undefined; next(); });
}, async (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: "File .lua, .txt, .js, atau .json wajib diunggah (maks. 5 MB)." });
  const title = String(req.body.title || "").trim().slice(0, 120);
  if (!title) return res.status(400).json({ success: false, message: "Judul script wajib diisi." });
  const description = String(req.body.description || "").trim().slice(0, 3000);
  const tag = String(req.body.tag || "").trim().slice(0, 60);
  const encryptMode = String(req.body.encryptMode || req.body.encrypt_mode || "none").slice(0, 40);
  const visibility = ["private", "public"].includes(String(req.body.visibility).toLowerCase()) ? String(req.body.visibility).toLowerCase() : "public";
  const ext = safeFileName(req.file.originalname);
  const key = `scripts/${req.auth.sub}/${randomUUID()}${ext}`;
  try {
    await s3.send(new PutObjectCommand({
      Bucket: bucket, Key: key, Body: req.file.buffer,
      ContentType: req.file.mimetype || "text/plain",
      Metadata: { owner: String(req.auth.sub) }
    }));
    try {
      const inserted = await pool.query(
        `INSERT INTO scripts (creator_id,title,description,tag,encrypt_mode,visibility,status,file_path,preview_source)
         VALUES ($1,$2,$3,$4,$5,$6,'pending',$7,$8)
         RETURNING id,creator_id,title,description,tag,encrypt_mode,visibility,status,file_path,created_at,updated_at,downloads`,
        [req.auth.sub,title,description,tag,encryptMode,visibility,key,req.file.buffer.toString("utf8",0,Math.min(req.file.buffer.length,12000))]
      );
      return res.status(201).json({ success: true, message: "Script berhasil diunggah dan menunggu moderasi.", script: inserted.rows[0] });
    } catch (dbError) {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })).catch(() => {});
      throw dbError;
    }
  } catch (error) {
    console.error("script upload:", error.message);
    return res.status(500).json({ success: false, message: "Gagal menyimpan script." });
  }
});

storageRouter.get("/scripts/:id/download_auth", requireAuth, async (req,res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({success:false,message:"ID script tidak valid"});
  try {
    const r = await pool.query("SELECT id,creator_id,file_path,visibility,status,title FROM scripts WHERE id=$1",[id]);
    const s = r.rows[0];
    if (!s || !s.file_path || (s.status !== "approved" && String(s.creator_id) !== String(req.auth.sub))) {
      return res.status(404).json({success:false,message:"File script tidak ditemukan"});
    }
    res.json({success:true,file_path:s.file_path,download_url:`/api/scripts/file/${encodeURIComponent(s.file_path)}`});
  } catch(e) { console.error("download auth:",e.message); res.status(500).json({success:false,message:"Gagal menyiapkan download"}); }
});

storageRouter.get("/scripts/:id/download", async (req,res) => {
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({success:false,message:"ID script tidak valid"});
  try {
    const r=await pool.query("SELECT creator_id,file_path,visibility,status,title FROM scripts WHERE id=$1",[id]);
    const s=r.rows[0];
    if(!s||!s.file_path||s.visibility!=="public"||s.status!=="approved")return res.status(404).json({success:false,message:"Script tidak ditemukan"});
    await s3.send(new GetObjectCommand({Bucket:bucket,Key:s.file_path})).then(async obj=>{
      await pool.query("UPDATE scripts SET downloads=downloads+1 WHERE id=$1",[id]);
      res.setHeader("Content-Type",obj.ContentType||"text/plain; charset=utf-8");
      res.setHeader("Content-Disposition",`attachment; filename="${String(s.title).replace(/["\\\\\r\n]/g,"_")}.lua"`);
      if(obj.ContentLength)res.setHeader("Content-Length",String(obj.ContentLength));
      obj.Body.pipe(res);
    });
  } catch(e){console.error("script download:",e.message);if(!res.headersSent)res.status(500).json({success:false,message:"Gagal mengunduh script"});}
});

storageRouter.get("/scripts/file/*path", async (req,res) => {
  if(!ready())return res.status(503).json({success:false,message:"Object storage belum siap"});
  const key=Array.isArray(req.params.path)?req.params.path.join("/") : String(req.params.path||"");
  if(!key.startsWith("scripts/"))return res.status(400).json({success:false,message:"Path file tidak valid"});
  try {
    const r=await pool.query("SELECT s.title,s.status,s.visibility FROM scripts s WHERE s.file_path=$1",[key]);
    if(!r.rowCount||r.rows[0].status!=="approved"||r.rows[0].visibility!=="public")return res.status(404).json({success:false,message:"File tidak ditemukan"});
    const obj=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key}));
    res.setHeader("Content-Type",obj.ContentType||"text/plain; charset=utf-8");
    if(obj.ContentLength)res.setHeader("Content-Length",String(obj.ContentLength));
    obj.Body.pipe(res);
  }catch(e){console.error("file fetch:",e.message);if(!res.headersSent)res.status(404).json({success:false,message:"File tidak ditemukan"});}
});

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => cb(null, ["image/jpeg", "image/png", "image/webp"].includes(file.mimetype))
});

storageRouter.post("/user/profile-photo", requireAuth, (req,res,next) => {
  if (!ready()) return res.status(503).json({success:false,message:"Object storage belum siap"});
  imageUpload.single("file")(req,res,error=>error?next(error):next());
}, async (req,res) => {
  if (!req.file) return res.status(400).json({success:false,message:"Foto JPG, PNG, atau WebP wajib diunggah (maks. 3 MB)."});
  const ext = ({ "image/jpeg":".jpg", "image/png":".png", "image/webp":".webp" })[req.file.mimetype];
  const key = `profile-photos/${req.auth.sub}/${randomUUID()}${ext}`;
  try {
    await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:req.file.buffer,ContentType:req.file.mimetype}));
    await pool.query("UPDATE app_users SET profile_photo_key=$1, profile_url=$2, updated_at=NOW() WHERE id=$3",
      [key,`/api/user/profile-photo/${req.auth.sub}`,req.auth.sub]);
    res.json({success:true,message:"Foto profil diperbarui",profile_url:`/api/user/profile-photo/${req.auth.sub}`});
  } catch(e) {
    await s3.send(new DeleteObjectCommand({Bucket:bucket,Key:key})).catch(()=>{});
    console.error("profile photo upload:",e.message);
    res.status(500).json({success:false,message:"Gagal menyimpan foto profil"});
  }
});

storageRouter.get("/user/profile-photo/:userId", async (req,res) => {
  const id=Number(req.params.userId);
  if(!Number.isSafeInteger(id)||id<1)return res.status(404).end();
  try {
    const r=await pool.query("SELECT profile_photo_key FROM app_users WHERE id=$1",[id]);
    const key=r.rows[0]?.profile_photo_key;
    if(!key||!key.startsWith("profile-photos/"))return res.status(404).end();
    const obj=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key}));
    res.setHeader("Content-Type",obj.ContentType||"image/jpeg");
    res.setHeader("Cache-Control","public, max-age=300");
    if(obj.ContentLength)res.setHeader("Content-Length",String(obj.ContentLength));
    obj.Body.pipe(res);
  } catch(e){console.error("profile photo fetch:",e.message);if(!res.headersSent)res.status(404).end();}
});
