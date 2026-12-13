import json
import math
import re
import struct
import zlib
from pathlib import Path

import pypdf

PDF_PATH = Path(r"C:\Users\PHILIPS\Desktop\test\2_5203956652721609221.pdf")
ROOT_DIR = Path(__file__).resolve().parent.parent
WWW_DIR = ROOT_DIR / "www"
DATA_DIR = WWW_DIR / "data"
ASSETS_DIR = WWW_DIR / "assets"

MODULE_METADATA = [
    ("Rentgenologiya va nurlanish asoslari", "1–24-savollar • Asosiy usullar va nurlanish ta'siri"),
    ("Radiatsion xavfsizlik va dozimetriya", "25–48-savollar • Xavfsizlik normalari va anatomiya"),
    ("Rentgen fizikasi va fotolaboratoriya", "49–72-savollar • Rentgen naychasi va tasvir fizikasi"),
    ("Ichki a'zolar va kontrast tekshiruvlar", "73–96-savollar • O'pka, oshqozon-ichak va himoya"),
    ("Bosh suyagi va umurtqa proyeksiyalari", "97–120-savollar • Bosh, bo'yin va umurtqa tasvirlari"),
    ("Bel-dumg'aza, raqamli rentgen va himoya", "121–144-savollar • Raqamli usullar va avariya qoidalari"),
    ("Ko'krak qafasi, yurak va kuchlanish tartibi", "145–168-savollar • Proyeksiyalar va kV ko'rsatkichlari"),
    ("Proyeksiyalar, kontrast va dozimetriya", "169–192-savollar • Maqsadli suratlar va dozalar"),
    ("Bosh travmalari, oshqozon-ichak va mammografiya", "193–216-savollar • Travma, kontrast va sut bezlari"),
    ("Mammografiya, suyaklar va yuqumli kasalliklar", "217–240-savollar • Suyak, OIV/gepatit va shok"),
    ("Shoshilinch tibbiy yordam va sanitariya", "241–264-savollar • Birinchi yordam va radiatsiya nazorati"),
    ("Nurlanish yuklamasi, urografiya va himoya", "265–288-savollar • Buyraklar va radiatsion himoya"),
    ("Rentgen tarixi, suyaklar va duktografiya", "289–312-savollar • Bo'g'imlar va sut bezi tekshiruvi"),
    ("Sut bezlari va ekskretor urografiya", "313–336-savollar • Mammografiya, urografiya va umurtqa"),
    ("Tasvir sifati, kontrast va texnika xavfsizligi", "337–360-savollar • Ekranlar, kontrast va ish tartibi"),
    ("Umurtqa, bo'g'imlar va tish rentgenografiyasi", "361–384-savollar • Yotqizish texnikasi va himoya"),
    ("Rentgen terapiyasi, qayta ishlash va tayyorlash", "385–408-savollar • Terapiya, fotokimyo va tayyorgarlik"),
    ("Shoshilinch yordam, raqamli usullar va anatomiya", "409–432-savollar • Tez yordam va yakuniy anatomiya"),
]


def normalize_text(text: str) -> str:
    text = text.replace("\ufb01", "fi").replace("\ufb02", "fl").replace("\xad", "").replace("\xa0", " ")
    text = re.sub(r"[ \t]+", " ", text)
    return text.strip()


def parse_pdf_questions() -> list[dict]:
    reader = pypdf.PdfReader(str(PDF_PATH))
    raw_lines: list[str] = []
    for page in reader.pages:
        extracted = page.extract_text() or ""
        for line in extracted.splitlines():
            cleaned = normalize_text(line)
            if cleaned:
                raw_lines.append(cleaned)

    q_re = re.compile(r"^(\d+)\.\s+(.*)$")
    opt_re = re.compile(r"^([A-D])\)\s*(.*)$")

    parsed: list[dict] = []
    cur_q: dict | None = None
    cur_opt: dict | None = None

    for line in raw_lines:
        if line.startswith("Tushundim.") or line in ("qo‘yaman.", "qo'yaman."):
            continue

        m_q = q_re.match(line)
        if m_q:
            if cur_q is not None:
                parsed.append(cur_q)
            cur_q = {
                "num": int(m_q.group(1)),
                "text": m_q.group(2).strip(),
                "options": [],
            }
            cur_opt = None
            continue

        m_o = opt_re.match(line)
        if m_o and cur_q is not None:
            cur_opt = {
                "label": m_o.group(1),
                "text": m_o.group(2).strip(),
            }
            cur_q["options"].append(cur_opt)
            continue

        if cur_opt is not None:
            cur_opt["text"] = f"{cur_opt['text']} {line}".strip()
        elif cur_q is not None:
            cur_q["text"] = f"{cur_q['text']} {line}".strip()

    if cur_q is not None:
        parsed.append(cur_q)

    assert len(parsed) == 432, f"Expected 432 questions, got {len(parsed)}"
    assert [q["num"] for q in parsed] == list(range(1, 433)), "Question numbering mismatch"

    final_questions: list[dict] = []
    for q in parsed:
        num = q["num"]
        module_id = (num - 1) // 24 + 1
        module_order = (num - 1) % 24 + 1

        clean_options: list[str] = []
        correct_indices: list[int] = []

        for idx, opt in enumerate(q["options"]):
            opt_text = opt["text"]
            has_star = "*" in opt_text
            if has_star:
                correct_indices.append(idx)
                opt_text = re.sub(r"\s*\*\s*", " ", opt_text).strip()
            opt_text = re.sub(r"\s+", " ", opt_text).strip()
            clean_options.append(opt_text)

        q_text = re.sub(r"\s+", " ", q["text"]).strip()
        source_note = None

        if num == 313:
            assert len(clean_options) == 3 and "yetishmayapti" in clean_options[2].lower()
            clean_options[2] = "duktografiya (manbada variant yetishmagan)"
            correct_indices = [2]
            source_note = (
                "Manba PDF da 313-savolning to'g'ri varianti tushib qolgan; "
                "219 va 291-savollarga muvofiq duktografiya belgilandi."
            )

        assert len(clean_options) in (3, 4), f"Q{num} has {len(clean_options)} options"
        assert len(correct_indices) == 1, f"Q{num} has {len(correct_indices)} correct answers: {correct_indices}"
        assert "*" not in q_text and all("*" not in o for o in clean_options), f"Stray * in Q{num}"

        for txt in [q_text, *clean_options]:
            for bad in ("\ufb01", "\ufb02", "\xad", "\xa0"):
                assert bad not in txt, f"Unnormalized char in Q{num}: {repr(txt)}"

        item = {
            "id": num,
            "moduleId": module_id,
            "moduleOrder": module_order,
            "question": q_text,
            "options": clean_options,
            "correctIndex": correct_indices[0],
            "points": 5,
        }
        if source_note:
            item["sourceNote"] = source_note
        final_questions.append(item)

    return final_questions


def build_modules(questions: list[dict]) -> list[dict]:
    modules: list[dict] = []
    for idx, (title, subtitle) in enumerate(MODULE_METADATA, start=1):
        mod_qs = [q for q in questions if q["moduleId"] == idx]
        assert len(mod_qs) == 24, f"Module {idx} has {len(mod_qs)} questions"
        start_num = (idx - 1) * 24 + 1
        end_num = idx * 24
        modules.append(
            {
                "id": idx,
                "number": idx,
                "title": title,
                "subtitle": subtitle,
                "startQuestion": start_num,
                "endQuestion": end_num,
                "questionCount": 24,
                "maxPoints": 24 * 5,
            }
        )
    assert len(modules) == 18
    return modules


def write_png_rgba(path: Path, size: int, opaque: bool = False) -> None:
    """Render a clean, anti-aliased app icon directly as RGBA PNG using zlib+struct."""
    w = h = size
    rows = bytearray()
    cx = cy = (size - 1) / 2.0
    radius_outer = size * 0.22
    # Rounded square mask helper
    half = size / 2.0
    inner = half - radius_outer

    for y in range(h):
        rows.append(0)  # filter type 0
        ny = y / (h - 1)
        for x in range(w):
            nx = x / (w - 1)
            # Rounded rect signed distance
            if opaque:
                alpha = 255
            else:
                dx = max(abs(x - cx) - inner, 0.0)
                dy = max(abs(y - cy) - inner, 0.0)
                dist = math.hypot(dx, dy) - radius_outer

                if dist > 1.0:
                    rows.extend((0, 0, 0, 0))
                    continue

                alpha = 255
                if dist > -0.5:
                    alpha = max(0, min(255, int(round((1.0 - dist) / 1.5 * 255))))

            # Diagonal deep-teal gradient
            t = 0.55 * nx + 0.45 * ny
            r = int(round(13 * (1 - t) + 15 * t))
            g = int(round(148 * (1 - t) + 118 * t))
            b = int(round(136 * (1 - t) + 110 * t))

            # Subtle top glow
            glow = max(0.0, 1.0 - math.hypot(nx - 0.3, ny - 0.25) * 1.45)
            r = min(255, int(r + glow * 26))
            g = min(255, int(g + glow * 45))
            b = min(255, int(b + glow * 42))

            # Draw medical/radiology rounded badge & cross + pulse ring in white
            px = (x - cx) / size
            py = (y - cy) / size
            d_ring = abs(math.hypot(px, py) - 0.28)
            in_cross_v = abs(px) < 0.055 and abs(py) < 0.165
            in_cross_h = abs(py) < 0.055 and abs(px) < 0.165
            # Small radiation-inspired dots around ring at 45 deg
            dot_hit = False
            for angle_deg in (45, 135, 225, 315):
                rad = math.radians(angle_deg)
                ax = 0.28 * math.cos(rad)
                ay = 0.28 * math.sin(rad)
                if math.hypot(px - ax, py - ay) < 0.032:
                    dot_hit = True
                    break

            fg = 0.0
            if in_cross_v or in_cross_h:
                fg = 1.0
            elif d_ring < 0.024:
                fg = max(0.0, min(1.0, (0.024 - d_ring) / 0.008)) * 0.92
            elif dot_hit:
                fg = 0.98

            if fg > 0:
                r = int(round(r * (1 - fg) + 255 * fg))
                g = int(round(g * (1 - fg) + 255 * fg))
                b = int(round(b * (1 - fg) + 255 * fg))

            rows.extend((r, g, b, alpha))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(rows), level=9)
    png_bytes = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")
    path.write_bytes(png_bytes)


def write_svg_icon(path: Path) -> None:
    svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0D9488"/>
      <stop offset="100%" stop-color="#0F766E"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="112" fill="url(#bg)"/>
  <circle cx="256" cy="256" r="144" fill="none" stroke="#FFFFFF" stroke-width="22" stroke-opacity="0.92"/>
  <rect x="228" y="172" width="56" height="168" rx="16" fill="#FFFFFF"/>
  <rect x="172" y="228" width="168" height="56" rx="16" fill="#FFFFFF"/>
  <circle cx="358" cy="154" r="16" fill="#FFFFFF"/>
  <circle cx="154" cy="154" r="16" fill="#FFFFFF"/>
  <circle cx="154" cy="358" r="16" fill="#FFFFFF"/>
  <circle cx="358" cy="358" r="16" fill="#FFFFFF"/>
</svg>
"""
    path.write_text(svg, encoding="utf-8")


def main() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)

    questions = parse_pdf_questions()
    modules = build_modules(questions)

    payload = {
        "appTitle": "RentgenTest",
        "pointsPerQuestion": 5,
        "questionsPerModule": 24,
        "totalModules": len(modules),
        "totalQuestions": len(questions),
        "maxTotalPoints": len(questions) * 5,
        "modules": modules,
        "questions": questions,
    }

    json_path = DATA_DIR / "questions.json"
    json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    js_path = DATA_DIR / "questions.js"
    js_content = (
        "// Auto-generated by scripts/build_questions.py — do not edit manually.\n"
        f"export const MODULES = {json.dumps(modules, ensure_ascii=False, indent=2)};\n\n"
        f"export const QUESTIONS = {json.dumps(questions, ensure_ascii=False, indent=2)};\n\n"
        "export const QUESTION_MAP = new Map(QUESTIONS.map((q) => [q.id, q]));\n"
    )
    js_path.write_text(js_content, encoding="utf-8")

    write_svg_icon(ASSETS_DIR / "icon.svg")
    write_png_rgba(ASSETS_DIR / "icon-192.png", 192)
    write_png_rgba(ASSETS_DIR / "icon-512.png", 512)
    write_png_rgba(ASSETS_DIR / "apple-touch-icon.png", 180, opaque=True)
    write_png_rgba(ASSETS_DIR / "icon-1024.png", 1024, opaque=True)

    print(f"Generated {len(modules)} modules and {len(questions)} questions.")
    print(f"JSON: {json_path}")
    print(f"JS:   {js_path}")
    print(f"Icons written to: {ASSETS_DIR}")


if __name__ == "__main__":
    main()
