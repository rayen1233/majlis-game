# المجلس (اسم مؤقت)

لعبة أسئلة بين فريقين: ٣٦ سؤالاً، ٦ فئات، كرت أحمر وقاعدة الـ٤٠٠.
الشاشة تعرض اللوحة، واللاعبون يمسحون رمز QR ويجاوبون من جوالاتهم.

## التشغيل

```bash
npm start        # http://localhost:3000
npm test
```

- `/host.html` شاشة اللعب (التلفزيون) · `/join.html` جوال اللاعب
- لا توجد مكتبات تشغيل خارجية (Node 20+). `public/vendor/qrcode.mjs` هو qrcode-generator (MIT).
- متغيرات: `PORT`، `TRIAL=0` لتفعيل الحد الأسبوعي، `ADMIN_KEY`، `PUBLIC_URL`، `DATA_FILE`.
- الخطوط: Lalezar و IBM Plex Sans Arabic (OFL) من حزم Fontsource.
