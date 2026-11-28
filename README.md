# UZ GTA — 3D Ochiq Shahar O'yini (Samarqand & Toshkent)

O'yin ichiga o'zingizning **3D odam modellaringiz (`people1.glb`, `people2.glb`, `people3.glb`)**, **3D mashinalaringiz** va **har bir harakat/mashina uchun alohida ovozlaringizni** hech qanday kod yozmasdan qo'shishingiz mumkin.

---

## 1. Ovozlar papkalari (`sounds/`) — Qaysi papkada qaysi ovoz turadi?

Har bir harakat va mashina motori uchun alohida papka yaratilgan. Istalgan **`.mp3`, `.wav`, `.ogg`, `.m4a`** ovoz faylini mos papkaga tashlang — o'yin avtomatik topib ijro etadi!
Agar bitta papkaga bir nechta ovoz fayli tashlasangiz (masalan `sounds/npc_voice/` ichiga 3 ta ovoz), o'yin ularni **tasodifiy almashtirib** ijro etadi. Papka bo'sh bo'lsa, o'yinning standart ovozi ishlab turadi.

| Papka manzili | Bu papkada qaysi ovoz turadi? | Qachon ijro etiladi? |
|---|---|---|
| **`sounds/hit/`** | **Urganda chiqadigan ovoz** | Asosiy personaj yoki odamlar musht (`HIT`) / tepki (`KICK`) bilan urganda |
| **`sounds/fall/`** | **Yiqilganda chiqadigan ovoz** | Odam kaltak yeb yerga yiqilgan paytda |
| **`sounds/npc_voice/`** | **Odam aytgan ovoz (baqirish / gap)** | Odamni urganda va u o'rnidan turib g'azab bilan javob qaytarayotganda |
| **`sounds/car_enter/`** | **Mashinaga mingandagi ovoz** | Mashinaga o'tirganda (eshik yopilishi / o't oldirish ovozi) |
| **`sounds/car_crash/`** | **Faqat mashinaga borib urilganda chiqadigan ovoz** | **Faqat** boshqa mashinaga borib urilganda / solganda (devor emas, aynan mashina-mashina to'qnashuvi!) |
| **`sounds/engine_malibu/`** | **Malibu motor ovozi** | **Malibu** mashinasini haydaganda (gaz bosilganda RPM ga qarab o'zgaradi) |
| **`sounds/engine_gentra/`** | **Gentra (Jentra) motor ovozi** | **Gentra** mashinasini haydaganda |
| **`sounds/engine_cobalt/`** | **Cobalt motor ovozi** | **Cobalt** mashinasini haydaganda |
| **`sounds/engine_other_cars/`** | **Qolgan barcha mashinalar motor ovozi** | **Matiz, Damas** va boshqa qo'shilgan barcha mashinalarni haydaganda |

### Papkalar tuzilishi:
```text
sounds/
├── hit/                <- Urganda (musht/tepki tekkan paytda) chiqadigan ovoz
├── fall/               <- Odam yerga yiqilganda chiqadigan ovoz
├── npc_voice/          <- Odam kaltak yeganda / g'azablanib turganda aytadigan ovozlar
├── car_enter/          <- Mashinaga mingandagi ovoz
├── car_crash/          <- Faqat boshqa mashinaga borib solganda (urilganda) chiqadigan ovoz
├── engine_malibu/      <- Malibu motor ovozi
├── engine_gentra/      <- Gentra (Jentra) motor ovozi
├── engine_cobalt/      <- Cobalt motor ovozi
└── engine_other_cars/  <- Matiz, Damas va qolgan barcha mashinalar motor ovozi
```

---

## 2. 3D Odamlar (`people1.glb`, `people2.glb`, `people3.glb`) va 3D Modellar (`models/`)

Barcha `.glb` fayllarni **`models/`** papkasiga tashlang:

- **`models/character.glb`** — Asosiy o'yinchi personaj.
- **`models/people1.glb`, `models/people2.glb`, `models/people3.glb`** (xohlasangiz `people4.glb` ham qo'shish mumkin) — Shahar odamlari!
  - Ular asosiy personaj bilan **bir xil animatsiya tizimida** ishlaydi (`Walk`, `Run`, `Idle`, `Death`, `HitRecieve`, `Punch_Left`, `Punch_Right`, `Kick_Left`, `Kick_Right`).
  - Shahar bo'ylab **piyoda yuradi**, parklardagi **skamekalarda o'tiradi** va tog'dan-tog'gacha oqadigan **daryoda cho'miladi**.
  - Asosiy personaj borib ulardan birini ursa: u avval **yiqilib yotib qoladi** (`sounds/hit/`, `sounds/npc_voice/`, `sounds/fall/`), so'ng **qaytib o'rnidan turib** (`sounds/npc_voice/`) yugurib kelib asosiy personajni **urib-kaltaklab ketadi**!
- **`models/*.glb`** (masalan `malibu_opt.glb`, `gentra.glb`, `cobalt_opt.glb`, `matiz.glb`, `damas_opt.glb`) — Haydaladigan mashinalar va shahar trafiki.
- **`models/tashkent.glb`**, **`models/registan.glb`** — Toshkent teleminorasi va Samarqand Registon maydoni.
- **`models/loading.lottie`** — Ilova yuklanish animatsiyasi (to'liq ekran).

---

## 3. O'zgarishlarni qo'llash

Yangi `.glb` yoki ovoz fayllarini qo'shganingizdan so'ng:
```bash
npm run sync:models
npm run build
```
(`npm run dev` va `npm run build` bu sinxronizatsiyani avtomatik ham bajaradi.)
