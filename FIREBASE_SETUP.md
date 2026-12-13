# RentgenTest Beta — Firebase (Google Kirish + Bulutli Saqlash) Sozlash

Beta versiya (`beta` tarmog'i → `https://rentgentest-beta.vercel.app`) foydalanuvchilarning **ismi**, **email manzili** va barcha **test natijalarini** Google orqali kirish va Firebase Firestore da saqlash uchun tayyorlangan.

## 5 ta tezkor qadam (Firebase Console)

1. **Loyiha yarating:**
   - [console.firebase.google.com](https://console.firebase.google.com) ga kiring → **Add project** (masalan: `rentgentest-beta`).

2. **Google orqali kirishni yoqing:**
   - Chap menyudan **Build → Authentication → Get started**.
   - **Sign-in method** bo'limida **Google** ni yoqing (**Enable**) va loyiha emailini tanlab **Save** bosing.
   - **Settings → Authorized domains** ichiga Vercel manzilingizni qo'shing:
     `rentgentest-beta.vercel.app`

3. **Firestore ma'lumotlar bazasini yoqing:**
   - Chap menyudan **Build → Firestore Database → Create database** (Production mode, eng yaqin region masalan `europe-west` yoki `eur3`).
   - **Rules** bo'limiga loyihadagi [firestore.rules](firestore.rules) faylidagi qoidalarni joylang va **Publish** bosing (har bir foydalanuvchi faqat o'z ma'lumotlarini ko'radi va saqlaydi).

4. **Web ilova konfiguratsiyasini oling:**
   - **Project Settings (⚙️) → Your apps → Web (`</>`)** ilova qo'shing.
   - Sizga berilgan `firebaseConfig` obyektini (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`) nusxalang.

5. **Ilovaga ulang (2 usuldan biri):**
   - **Darhol sinash uchun:** `https://rentgentest-beta.vercel.app` ni ochib, **"Google kirish → Firebase konfiguratsiyasini ulash"** oynasiga `firebaseConfig` ni joylang.
   - **Barcha foydalanuvchilar uchun doimiy saqlash:** `www/js/firebase-config.js` faylidagi `FIREBASE_CONFIG` o'rniga shu qiymatlarni yozing, `beta` tarmog'iga commit/push qiling va Vercel `rentgentest-beta` ni yangilang.
