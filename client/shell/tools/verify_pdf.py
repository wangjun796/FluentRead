# 双语版验证：对比原版/双语版的大图数量（重绘插图证据）并逐页渲染 PNG 供人工/视觉比对。
# 用法: python3 tools/verify_pdf.py [bilingual.pdf] [original.pdf]
import os
import subprocess
import sys

from pypdf import PdfReader

BILINGUAL = sys.argv[1] if len(sys.argv) > 1 else "/workspace/ocr_translate_test_2412.16119v1.bilingual.pdf"
ORIGINAL = sys.argv[2] if len(sys.argv) > 2 else "/workspace/.scratch/original.pdf"
OUT = "/workspace/.scratch/render"
os.makedirs(OUT, exist_ok=True)

for tag, path in (("bi", BILINGUAL), ("orig", ORIGINAL)):
    r = PdfReader(path)
    print(f"== {tag}: {len(r.pages)} pages ==")
    big = 0
    for i, p in enumerate(r.pages, 1):
        try:
            xo = p.get("/Resources", {}).get("/XObject", {})
            cnt = 0
            for name in xo:
                o = xo.get_object()
                if o.get("/Subtype") == "/Image":
                    w, h = int(o["/Width"]), int(o["/Height"])
                    if w * h > 150000:
                        cnt += 1
            if cnt:
                print(f"  page {i}: {cnt} big images")
            big += cnt
        except Exception as e:
            print(f"  page {i}: ERR {e}")
    print(f"  TOTAL big images: {big}")

subprocess.run(["pdftoppm", "-r", "130", "-png", BILINGUAL, f"{OUT}/bi"], check=True)
subprocess.run(["pdftoppm", "-r", "130", "-png", ORIGINAL, f"{OUT}/orig"], check=True)
print("rendered to", OUT)
