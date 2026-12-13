# RentgenTest — Android (.apk), iPhone (.ipa) va Vercel loyihasi

`2_5203956652721609221.pdf` faylidagi **432 ta** rentgenologiya test savoli **18 ta modulga** (har bir modulda **24 tadan savol**) ajratilgan oflayn-tayyor mobil ilova.

## Asosiy imkoniyatlar
- **18 ta modul × 24 savol**: barcha 432 ta savol tartibli modullarga bo'lingan.
- **Ball tizimi**: har bir to'g'ri javob uchun **+5 ball** (bitta modulda maksimal **120 ball**, jami **2160 ball**), foiz ko'rsatkichi va 5 ballik baholash (`A'lo`, `Yaxshi`, `Qoniqarli`, `Qoniqarsiz`).
- **Mashq va Imtihon rejimlari**:
  - **Mashq rejimi** — javob belgilangan zahoti to'g'ri yoki xatoligini yashil/qizil rangda ko'rsatadi.
  - **Imtihon rejimi** — barcha 24 savol yakunlangach umumiy ball va xatolar tahlilini beradi.
- **To'liq tarix va natijalarni saqlash**: barcha urinishlar (`1-urinish`, `2-urinish`, ...) va har bir savolga berilgan javoblar qurilmada (`IndexedDB` / `localStorage`) doimiy saqlanadi. JSON zaxira yuklab olish va tiklash mavjud.
- **Xatolar ustida ishlash va cheksiz qayta yechish**: xato qilingan savollar **Xatolar** bo'limida jamlanadi; qayta yechish urinishlari soni cheklanmagan.

---

## 1. Vercel ga joylash (Hosting)

Loyihada Vercel uchun tayyor `vercel.json`, `.vercelignore` va `dist/rentgentest-vercel.zip` fayllari tayyorlangan:

### A-usul: GitHub orqali (tavsiya etiladi — ham Vercel, ham APK/IPA birga ishlaydi)
1. GitHub da yangi bo'sh repository yarating (masalan, `rentgentest`).
2. Loyiha papkasida quyidagi buyruqni bajaring (Git allaqachon sozlangan va commit qilingan):
   ```bash
   git remote add origin https://github.com/<SIZNING_USERNAME>/rentgentest.git
   git push -u origin main
   ```
3. [vercel.com](https://vercel.com) ga kirib **Add New → Project** tugmasini bosing va `rentgentest` repository sini tanlang.
4. `vercel.json` avtomatik ravishda `www` papkasini nashr qiladi — qo'shimcha sozlash shart emas, **Deploy** ni bosing.

### B-usul: Vercel CLI orqali
Node.js o'rnatilgan kompyuterda:
```bash
npm i -g vercel
vercel --prod
```

---

## 2. `.apk` (Android) va `.ipa` (iPhone) fayllarini olish

Ushbu Windows kompyuterida Android SDK, Java JDK va macOS/Xcode o'rnatilmagani sababli `.apk` va `.ipa` fayllarini avtomatik yig'uvchi **GitHub Actions** jarayoni (`.github/workflows/build-mobile.yml`) tayyorlab qo'yildi:

1. Yuqoridagi **1-bo'lim A-usul** bo'yicha loyihani GitHub ga `push` qiling.
2. GitHub repository sahifasida **Actions** bo'limiga kiring — **Build Android APK & iOS IPA** jarayoni avtomatik ishga tushadi (5–8 daqiqa davom etadi):
   - **`RentgenTest-android-apk`** → ichida tayyor **`RentgenTest-android.apk`** (Android telefonga to'g'ridan-to'g'ri o'rnatiladi).
   - **`RentgenTest-ios-ipa`** → ichida Xcode orqali yig'ilgan **`RentgenTest-ios-unsigned.ipa`** (iPhone ga **Sideloadly** / **AltStore** orqali o'rnatish yoki Apple Developer hisobi bilan imzolash uchun).
3. Istasangiz `v1.0.0` tegi bilan push qilsangiz (`git tag v1.0.0 && git push origin v1.0.0`), GitHub **Releases** bo'limiga `.apk` va `.ipa` avtomatik biriktiriladi.

> **Eslatma (iPhone foydalanuvchilari uchun):** Apple cheklovlari sabab imzolanmagan `.ipa` faylni oddiy fayldek ochib bo'lmaydi (Sideloadly/AltStore yoki Apple Developer sertifikati talab etiladi). Shu sababli iPhone uchun eng qulay va bepul yo'l — **Vercel havolasini Safari da ochib, Ulashish (Share) → "Bosh ekranga qo'shish"** tugmasini bosishdir: u to'liq oflayn ishlaydigan mustaqil ilovaga aylanadi.

---

## 3. Lokal kompyuterda tekshirish (Wi-Fi orqali)

```bash
python start_app.py
```
Terminalda chiqadigan Wi-Fi manzilini (`http://<IP>:8080`) telefon brauzerida oching.
