from PIL import Image, ImageDraw, ImageFont
from pathlib import Path
import math
out=Path("public/reactions");out.mkdir(parents=True,exist_ok=True)
font=ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",30)
small=ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",10)
items=[("yes","YES!","#b9f1da","#164c3f"),("lol","LOL","#ffe195","#775227"),("love","LOVE","#ffd5e5","#a22d5b"),("wow","WOW","#d7d1ff","#51429c"),("brb","BRB","#cadfff","#305c9b"),("nope","NOPE","#ffd6c8","#994533"),("party","LET'S GO","#c1edee","#225d65"),("hello","HEY!","#e7e6ed","#4e4961")]
for key,label,bg,fg in items:
 frames=[]
 for i in range(12):
  im=Image.new("RGB",(192,144),bg);d=ImageDraw.Draw(im);t=i/12*math.tau
  for j in range(8):
   a=j*math.tau/8+t*.3;x=96+70*math.cos(a);y=68+50*math.sin(a)
   d.ellipse((x-3,y-3,x+3,y+3),fill=fg)
  y=51+math.sin(t)*5
  d.rounded_rectangle((21,y-11,171,y+41),radius=16,fill=fg)
  box=d.textbbox((0,0),label,font=font);w=box[2]-box[0]
  f=font if w<140 else ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",23)
  box=d.textbbox((0,0),label,font=f);w=box[2]-box[0];d.text(((192-w)/2,y-2),label,font=f,fill=bg)
  d.text((77,121),"quanto",font=small,fill=fg)
  frames.append(im)
 frames[0].save(out/(key+".png"))
 frames[0].save(out/(key+".gif"),save_all=True,append_images=frames[1:],duration=80,loop=0,optimize=True)
 print(key,(out/(key+".gif")).stat().st_size)
