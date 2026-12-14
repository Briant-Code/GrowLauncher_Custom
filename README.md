# GrowLauncher Private — Railway starter

Backend independen untuk pengujian kelas yang diizinkan. Tidak memakai password akun Discord; bot hanya memverifikasi identitas Discord melalui slash command dan membuat password khusus aplikasi.

## Struktur Railway

- `Postgres`: database Railway yang sudah diprovisikan.
- `GrowLauncher-API`: jalankan `npm start`.
- `GrowLauncher-Discord-Bot`: jalankan `npm run start:bot`.

Kedua service app perlu `DATABASE_URL=${{Postgres.DATABASE_URL}}`.
API perlu `JWT_SECRET` (random secret minimal 32 karakter).
Bot perlu `DISCORD_BOT_TOKEN` dan `DISCORD_CLIENT_ID`. `DISCORD_GUILD_ID` opsional (untuk command server-guild saat pengujian).

## API yang didukung tahap 1

- `GET /health`
- `GET /api/discord-id`
- `POST /api/login` dengan JSON `{ "discord_id": "...", "password": "..." }`
- `GET /api/user` dengan header `Authorization: Bearer <token>`

Login response mengikuti field model yang terlihat pada DEX: `success`, `message`, `token`, `user`; DTO user memakai `username`, `name`, `role`, `discord_id`.

## Registrasi

Di Discord, jalankan `/register`. Bot membuat akun lokal dan memberikan password khusus aplikasi secara ephemeral. Password Discord tidak pernah diminta atau disimpan.

## Catatan kompatibilitas

ZIP Smali yang diterima memuat beberapa kelas dan deklarasi endpoint, bukan seluruh sumber backend/API contract. Karena itu endpoint scripts, creator, configuration, profile-photo dan upload/download belum diimplementasikan. API mengembalikan HTTP 501 untuk endpoint yang belum didukung; jangan menganggap semua fitur GrowLauncher sudah kompatibel sebelum kontrak setiap endpoint dianalisis dan diuji.

## Deploy

1. Upload folder ini ke repository GitHub milikmu.
2. Hubungkan repository ke service `GrowLauncher-API` di Railway.
3. Set root directory kosong, start command `npm start`.
4. Set `DATABASE_URL` ke `${{Postgres.DATABASE_URL}}`, dan isi `JWT_SECRET`.
5. Untuk service bot gunakan repo yang sama dan start command `npm run start:bot`; isi `DATABASE_URL`, `DISCORD_BOT_TOKEN`, `DISCORD_CLIENT_ID`, dan opsional `DISCORD_GUILD_ID`.
6. Deploy, lalu uji `/health` sebelum menghubungkan APK.

## Local checks

```bash
npm install
npm run check
```
