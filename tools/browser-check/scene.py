"""Draws scene.jpg, the simulated camera picture for check.mjs: sky, sun, houses and trees.
The horizon is placed for a camera tilted 20 degrees up with a 65 degree field of view.

    python3 scene.py scene.jpg      (needs numpy and pillow)
"""
import sys, numpy as np
from PIL import Image, ImageFilter
rng=np.random.default_rng(4); W,H=1080,1920; hz=1508
y,x=np.mgrid[0:H,0:W].astype(float)
t=np.clip(y/hz,0,1)[...,None]
im=(1-t)*np.array([58,104,165])+t*np.array([188,205,218])
def noise(sx,sy):
    a=np.zeros((H,W))
    for o in range(5):
        n=rng.random((max(2,int(H/sy*2**o)),max(2,int(W/sx*2**o))))
        a+=np.array(Image.fromarray((n*255).astype('uint8')).resize((W,H),Image.BICUBIC))/255/2**o
    return a/1.94
c=np.clip((noise(700,260)-.53)*4,0,1)[...,None]*.75
im=im*(1-c)+np.array([226,230,235])*c
r=np.hypot(x-770,y-900)[...,None]
im+=np.array([255,240,205])*(.9*np.exp(-r/70)+.38*np.exp(-r/330))
im=np.where(r<36,255,im)
im=np.clip(im,0,255)
# houses and trees in silhouette
top=np.full(W,1530.)+12*np.sin(np.arange(W)/90)
X=np.arange(W)
def roof(a,b,wall,peak):
    m=(X>=a)&(X<=b); top[m]=np.minimum(top[m],wall-(wall-peak)*(1-np.abs((X[m]-(a+b)/2)/((b-a)/2))))
roof(90,430,1430,1310); roof(610,900,1450,1360)
top[(X>330)&(X<365)]=1300
g=np.zeros((H,W),bool)|(y>top[None,:])
for cx,cy,s in [(520,1420,75),(1000,1390,105),(20,1440,70)]:
    for _ in range(110):
        a,b=rng.normal(0,s*.5,2); q=rng.uniform(10,s*.34); g|=(x-cx-a)**2+(y-cy-b)**2<q*q
    g|=(abs(x-cx)<9)&(y>cy)
dark=np.array([44,46,46])+18*noise(60,60)[...,None]
m=np.array(Image.fromarray((g*255).astype('uint8')).filter(ImageFilter.GaussianBlur(1.2)))[...,None]/255
im=im*(1-m)+dark*m+np.array([60,50,30])*np.exp(-r/330)*m
im+=rng.normal(0,2,im.shape)
Image.fromarray(np.clip(im,0,255).astype('uint8')).save(sys.argv[1],quality=93)
