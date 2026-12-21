# تحويل موقع DramaLive TV إلى تطبيق أندرويد (الهاتف و Android TV)

هذا المشروع مهيأ بالكامل ليتم تحويله إلى تطبيق أندرويد (APK / AAB) بأحد 3 طرق سهلة:

---

## الطريقة 1: عبر Capacitor (الأسهل لتغليف المشروع مباشرة)
1. ثبّت Capacitor في المشروع:
   ```bash
   npm install @capacitor/core @capacitor/cli @capacitor/android
   ```
2. ابنِ الواجهة وأضف منصة أندرويد (سيقرأ ملف `capacitor.config.json` تلقائياً):
   ```bash
   npm run build
   npx cap add android
   npx cap sync android
   npx cap open android
   ```
3. من Android Studio اضغط **Build > Build APK(s)**.

---

## الطريقة 2: عبر Bubblewrap / TWA (تطبيق PWA رسمي بدون شريط متصفح)
الموقع يحتوي بالفعل على `public/manifest.webmanifest` وجميع أيقونات أندرويد (`192x192`, `512x512`, `maskable`) وملف التحقق `public/.well-known/assetlinks.json`.
1. شغّل Bubblewrap باستخدام الملف الجاهز `android-wrapper/twa-manifest.json`:
   ```bash
   npx @bubblewrap/cli build
   ```
2. بعد توقيع التطبيق بالمفتاح، ضع بصمة `SHA256` في `public/.well-known/assetlinks.json` لإخفاء شريط المتصفح بالكامل.

---

## الطريقة 3: عبر Android Studio WebView مباشرة (الهاتف + Android TV)
توجد ملفات جاهزة بالكامل في مجلد `android-wrapper/`:
- `android-wrapper/MainActivity.kt`: يدعم ملء الشاشة التلقائي للفيديو، إبقاء الشاشة مضاءة أثناء البث المباشر، وزر الرجوع عبر الجسر `window.DramaLiveAndroid`.
- `android-wrapper/AndroidManifest.xml`: مهيأ بتسريع الهاردوير، دعم الروابط المباشرة، وأيقونة `LEANBACK_LAUNCHER` الخاصة بشاشات **Android TV**.

فقط أنشئ مشروع **Empty Views Activity** باسم حزمة `com.dramalive.tv` واستبدل `MainActivity.kt` و`AndroidManifest.xml` بالملفات المرفقة (مع تعديل `APP_URL` إلى رابط الاستضافة الخاص بك).
