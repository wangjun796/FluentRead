import zlib

def make_pdf(path):
    # minimal 2-page PDF with Helvetica text
    pages_content = [
        b"BT /F1 18 Tf 72 720 Td (Hello TranslateDoc Toolbar Test) Tj ET",
        b"BT /F1 14 Tf 72 720 Td (Second page with some English text for translation.) Tj ET",
    ]
    objs = []
    n = lambda b: objs.append(b)
    n(b"<< /Type /Catalog /Pages 2 0 R >>")
    n(b"<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>")
    n(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 7 0 R >> >> >>")
    data = pages_content[0]
    n(b"<< /Length %d >>\nstream\n%s\nendstream" % (len(data), data))
    n(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>")
    data2 = pages_content[1]
    n(b"<< /Length %d >>\nstream\n%s\nendstream" % (len(data2), data2))
    n(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, body in enumerate(objs, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    for off in offsets:
        out += b"%010d 00000 n \n" % off
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF" % (len(objs) + 1, xref)
    open(path, "wb").write(bytes(out))
    print("WROTE", path, len(out))

make_pdf("/workspace/.scratch/mini.pdf")
