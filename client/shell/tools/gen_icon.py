from PIL import Image, ImageDraw

S = 512
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# 圆角矩形渐变底（靛蓝）
r = int(S * 0.22)
mask = Image.new('L', (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=r, fill=255)
grad = Image.new('RGBA', (S, S))
gd = ImageDraw.Draw(grad)
for y in range(S):
    t = y / S
    c1 = (129, 140, 248)
    c2 = (67, 56, 202)
    gd.line([(0, y), (S, y)], fill=(int(c1[0] + (c2[0] - c1[0]) * t),
                                    int(c1[1] + (c2[1] - c1[1]) * t),
                                    int(c1[2] + (c2[2] - c1[2]) * t), 255))
img.paste(grad, (0, 0), mask)

# 三条白色文本行
lw = int(S * 0.075)
for (x0, y0, x1) in [(0.26, 0.34, 0.74), (0.26, 0.5, 0.58), (0.26, 0.66, 0.74)]:
    d.line([S * x0, S * y0, S * x1, S * y0], fill=(255, 255, 255, 255), width=lw)
    for x in (S * x0, S * x1):
        yy = S * y0
        d.ellipse([x - lw / 2, yy - lw / 2, x + lw / 2, yy + lw / 2], fill=(255, 255, 255, 255))

img.save('/workspace/client/shell/build/icon.png')
img.resize((256, 256), Image.LANCZOS).save('/workspace/client/shell/build/icon-256.png')
print('ICON_OK')
