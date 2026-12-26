"""Export prototype sprites and compare silhouettes at equal height."""
import json
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageChops

root = Path(__file__).resolve().parents[3] / 'assets/art'
out = root / 'vector_samples'
board = Image.new('RGB', (1200, 930), '#111c30')
draw = ImageDraw.Draw(board)
font_path = '/System/Library/Fonts/Hiragino Sans GB.ttc'
def font(size):
    return ImageFont.truetype(font_path, size)

data = {}
for i,(name,title,grip) in enumerate([
    ('ruyi_jingu_bang','如意金箍棒',662),
    ('fangtian_halberd','方天画戟',860),
    ('yitian_sword','倚天剑',814)
]):
    x = i*400
    draw.text((x+200,43),title,font=font(25),fill='white',anchor='mm')
    for j in range(2):
        folder = out if j else root/'weapons/pending'
        pic = Image.open(folder/(name+'.png')).convert('RGBA')
        if j:
            a = pic.getchannel('A')
            diff = ImageChops.difference(a,a.transpose(Image.Transpose.FLIP_LEFT_RIGHT))
            ratio = sum(diff.getdata()) / sum(a.getdata())
            print(name, 'alpha mismatch',round(ratio,5))
            assert ratio < 0.01 and a.getbbox()[1]>0 and a.getbbox()[3]<a.height
            small=pic.resize((384,384),Image.Resampling.LANCZOS)
            small.save(out/(name+'.webp'),lossless=True)
            data[name]=dict(width=384,height=384,gripX=192,gripY=round(grip*.384))
        top=80+421*j
        draw.rounded_rectangle((x+12,top,x+388,top+402),18,fill='#263852' if j else '#1d2b44')
        draw.text((x+32,top+13),'脚本绘制' if j else '原图',font=font(16),fill='#84e2db' if j else '#b1c4da')
        pic=pic.crop(pic.getbbox())
        pic.thumbnail((338,338),Image.Resampling.LANCZOS)
        board.paste(pic,(x+200-pic.width//2,top+46+(338-pic.height)//2),pic)
board.save(out/'comparison.png')

# Keep the prototype separate from the original three-way comparison.
better = Image.open(out/'ruyi_premium.png').convert('RGBA')
alpha = better.getchannel('A')
delta = ImageChops.difference(alpha, alpha.transpose(Image.Transpose.FLIP_LEFT_RIGHT))
ratio = sum(delta.getdata()) / sum(alpha.getdata())
print('ruyi_premium alpha mismatch', ratio)
assert ratio < 0.001 and alpha.getbbox()[1] > 0 and alpha.getbbox()[3] < alpha.height
icon = better.resize((384,384), Image.Resampling.LANCZOS)
icon.save(out/'ruyi_premium.webp', lossless=True)
data['ruyi_premium'] = dict(width=384,height=384,gripX=192,gripY=round((655-28)*.384))
(out/'grips.json').write_text(json.dumps(data,indent=2)+'\n')

sheet = Image.new('RGB',(1220,640),'#101a2c')
pen = ImageDraw.Draw(sheet)
for index,(label,sprite) in enumerate([
    ('初版', Image.open(out/'ruyi_jingu_bang.png').convert('RGBA')),
    ('精绘版',better)
]):
    top = 24 + index*230
    pen.rounded_rectangle((24,top,1196,top+216),20,fill='#22324b')
    pen.text((54,top+14),label,font=font(23),fill='#ffe193' if index else '#c2cee0')
    art = sprite.crop(sprite.getbbox()).transpose(Image.Transpose.ROTATE_90)
    art.thumbnail((1110,150),Image.Resampling.LANCZOS)
    sheet.paste(art,((1220-art.width)//2,top+124-art.height//2),art)
pen.text((54,504),'精绘版 · 小尺寸预览',font=font(21),fill='#ffe193')
for x,size in [(54,384),(530,192),(814,96)]:
    thumb=icon.resize((size,size),Image.Resampling.LANCZOS).transpose(Image.Transpose.ROTATE_90)
    sheet.paste(thumb,(x,583-size//2),thumb)
    pen.text((x+size+4,582),str(size)+' px',anchor='lm',font=font(16),fill='#c2cee0')
sheet.save(out/'ruyi_comparison.png')
