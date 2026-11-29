"""Real browser pixel tests. Requires Playwright, Pillow and an installed Chromium."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import urlparse
import json
import os
import shutil

from PIL import Image
from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]


def pdf_fixture(path, count=20):
    font_id = 3 + count * 2
    kids = " ".join(f"{3 + index * 2} 0 R" for index in range(count))
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>", f"<< /Type /Pages /Kids [{kids}] /Count {count} >>".encode()]
    for index in range(count):
        content = f"BT /F1 24 Tf 30 350 Td (LOCAL PDF PAGE {index + 1}) Tj ET".encode()
        objects.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 {font_id} 0 R >> >> /Contents {4 + index * 2} 0 R >>".encode())
        objects.append(b"<< /Length " + str(len(content)).encode() + b" >>\nstream\n" + content + b"\nendstream")
    objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    raw = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for number, value in enumerate(objects, 1):
        offsets.append(len(raw))
        raw.extend(f"{number} 0 obj\n".encode() + value + b"\nendobj\n")
    start = len(raw)
    raw.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode())
    for offset in offsets[1:]:
        raw.extend(f"{offset:010d} 00000 n \n".encode())
    raw.extend(f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF".encode())
    path.write_bytes(raw)


# Delay only completion notification: rendering, cancellation and cleanup still
# use the actual bundled PDF.js. This makes the scroll-away race reproducible.
PDF_LIFECYCLE_MODULE = r"""
import * as pdf from './pdf.min.mjs?lifecycle-actual';
export const GlobalWorkerOptions=pdf.GlobalWorkerOptions;
const seen=new WeakSet();
window.__pdfLifecycle={started:[],cancelled:[],cleaned:[],destroyed:0};
export function getDocument(options){
  const task=pdf.getDocument(options),destroy=task.destroy.bind(task);
  task.destroy=()=>{window.__pdfLifecycle.destroyed++;return destroy();};
  task.promise.then(document=>{
    const getPage=document.getPage.bind(document);
    document.getPage=async number=>{
      const page=await getPage(number);
      if(!seen.has(page)){
        seen.add(page);
        const cleanup=page.cleanup.bind(page),render=page.render.bind(page);
        page.cleanup=(...args)=>{window.__pdfLifecycle.cleaned.push(number);return cleanup(...args);};
        page.render=options=>{
          window.__pdfLifecycle.started.push(number);
          const running=render(options);
          return {
            promise:running.promise.then(()=>new Promise(resolve=>setTimeout(resolve,window.__renderDelay||0))),
            cancel(){window.__pdfLifecycle.cancelled.push(number);running.cancel();}
          };
        };
      }
      return page;
    };
  }).catch(()=>{});
  return task;
}
"""


def main():
    with TemporaryDirectory(prefix="capture-image-test-") as directory:
        fixtures = Path(directory)
        image = Image.new("RGBA", (8, 6))
        for y in range(6):
            for x in range(8):
                image.putpixel((x, y), (x * 20, y * 30, 50, 0 if x >= 4 and y >= 3 else 255))
        image.save(fixtures / "original.png")
        Image.new("RGBA", (3, 2), (0, 0, 255, 255)).save(fixtures / "edited.png")
        Image.new("RGBA", (128, 100), (0, 0, 0, 0)).save(fixtures / "blank.png")
        Image.new("RGBA", (8, 6), (10, 120, 200, 96)).save(fixtures / "semi.png")
        Image.new("RGBA", (5000, 4000), (30, 60, 90, 128)).save(fixtures / "large.png")
        Image.new("RGBA", (5000, 4000), (90, 30, 60, 128)).save(fixtures / "large-edited.png")
        Image.new("RGBA", (1600, 1250), (40, 100, 180, 128)).save(fixtures / "layer.png")
        pdf_fixture(fixtures / "pages.pdf")

        class Handler(SimpleHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                parsed = urlparse(self.path)
                route = parsed.path
                if route == "/__image_test/harness":
                    raw = b'<!doctype html><html lang="ko"><meta charset="utf-8"><script src="/captures-image.js"></script>'
                    self.send_response(200)
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                elif route == "/__image_test/media-harness":
                    raw = b'<!doctype html><html lang="ko"><meta charset="utf-8"><style>body{margin:0}#scroll{width:360px;height:600px;overflow:auto}#host{width:100%}</style><div id="scroll"><div id="host"></div></div><script src="/captures-media.js"></script>'
                    self.send_response(200)
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                elif route == "/vendor/pdfjs/pdf.min.mjs" and not parsed.query:
                    raw = PDF_LIFECYCLE_MODULE.encode()
                    self.send_response(200)
                    self.send_header("Content-Type", "text/javascript")
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                elif route.startswith("/__image_test/"):
                    name = route.rsplit("/", 1)[-1]
                    target = fixtures / name
                    if not target.is_file():
                        self.send_error(404)
                        return
                    raw = target.read_bytes()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/pdf" if target.suffix == ".pdf" else "image/png")
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                else:
                    super().do_GET()

        server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(ROOT)))
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as playwright:
                chromium = os.environ.get("CHROMIUM_PATH") or shutil.which("chromium")
                browser = playwright.chromium.launch(
                    executable_path=chromium,
                    headless=True,
                    args=["--no-sandbox", "--disable-dev-shm-usage"],
                )
                page = browser.new_page(viewport={"width": 390, "height": 844}, has_touch=True)
                errors = []
                requests = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.on("request", lambda request: requests.append(request.url))
                page.goto(f"http://127.0.0.1:{server.server_port}/__image_test/harness", wait_until="load")
                result = page.evaluate(r"""async()=>{
                  const assert=(value,message)=>{if(!value)throw Error(message);};
                  const same=(actual,expected,message)=>assert(JSON.stringify(actual)===JSON.stringify(expected),message+': '+JSON.stringify(actual));
                  const blob=async name=>(await fetch('/__image_test/'+name)).blob();
                  const original=await blob('original.png'),edited=await blob('edited.png'),blank=await blob('blank.png');
                  const output=document.createElement('canvas');
                  const pixel=(engine,x,y)=>{engine.render(output);return [...output.getContext('2d').getImageData(x,y,1,1).data];};
                  const cleanPixel=(engine,x,y)=>{engine.render(output,{annotations:false});return [...output.getContext('2d').getImageData(x,y,1,1).data];};
                  const pixels=(engine,options)=>{engine.render(output,options);return [...output.getContext('2d').getImageData(0,0,engine.width,engine.height).data];};
                  const size=engine=>[engine.width,engine.height];
                  let engine=await CaptureImage.create(original,{rotation:90});
                  same(size(engine),[6,8],'initial rotation dimensions');
                  same(pixel(engine,0,0),[0,150,50,255],'initial rotation top left');
                  same(pixel(engine,5,7),[140,0,50,255],'initial rotation bottom right');
                  assert(pixel(engine,0,7)[3]===0,'initial rotation keeps transparency');
                  assert(!engine.isOriginal,'rotation metadata differs from original');
                  engine.reset();same(size(engine),[8,6],'reset removes initial rotation');assert(engine.isOriginal,'reset recognized');
                  engine.undo();same(size(engine),[6,8],'undo reset restores initial rotation');
                  engine.redo();same(size(engine),[8,6],'redo reset');engine.destroy();

                  engine=await CaptureImage.create(original);
                  assert(!engine.canUndo&&!engine.canRedo&&engine.isOriginal,'clean initial history');
                  assert(engine.crop({x:1.2,y:1,width:0,height:2})===false,'zero crop is no-op');
                  assert(engine.crop({x:30,y:30,width:3,height:3})===false,'outside crop is no-op');
                  engine.line({x1:0,y1:1,x2:8,y2:1,color:'#00ff00',width:2});
                  engine.crop({x:2,y:0,width:4,height:4});
                  engine.stroke({points:[{x:0,y:3},{x:2,y:3},{x:4,y:3}],color:'#ff00ff',width:2});
                  engine.rotate();engine.crop({x:1,y:1,width:2,height:2});
                  same(size(engine),[2,2],'crop rotate crop dimensions');
                  same(pixel(engine,0,0),[255,0,255,255],'mark after crop moves correctly');
                  same(pixel(engine,1,0),[0,255,0,255],'mark before crop moves correctly');
                  engine.undo();engine.undo();
                  same(pixel(engine,1,2),[255,0,255,255],'undo geometry restores later mark');
                  engine.undo();same(pixel(engine,1,2),[60,60,50,255],'undo mark restores pixels');
                  engine.redo();same(pixel(engine,1,2),[255,0,255,255],'redo mark');
                  engine.undo();engine.line({x1:0,y1:3,x2:4,y2:3,color:'#0000ff',width:2});
                  assert(!engine.canRedo,'new branch clears redo');
                  engine.reset();assert(engine.isOriginal,'reset original state');
                  engine.stroke({points:[{x:1.5,y:1.5}],color:'#ff0000',width:1});assert(!engine.isOriginal,'edit after reset');
                  engine.undo();assert(engine.isOriginal,'undo edit returns original');
                  engine.redo();assert(!engine.isOriginal,'redo edit leaves original');
                  engine.undo();engine.undo();assert(!engine.isOriginal,'undo reset returns edited state');
                  engine.redo();assert(engine.isOriginal,'redo reset returns original');engine.destroy();

                  engine=await CaptureImage.create(edited,{rotation:90,originalBlob:original});
                  same(size(engine),[2,3],'edited file initial orientation');
                  same(pixel(engine,0,0),[0,0,255,255],'edited file initial pixels');
                  engine.reset();same(size(engine),[8,6],'true original reset dimensions');
                  same(pixel(engine,2,1),[40,30,50,255],'true original reset pixels');
                  engine.undo();same(size(engine),[2,3],'undo original reset restores saved edit');
                  same(pixel(engine,0,0),[0,0,255,255],'undo reset restores saved pixels');
                  engine.redo();engine.crop({x:4,y:3,width:4,height:3});
                  const transparent=await engine.toBlob();assert(transparent.type==='image/png','PNG export type');
                  const transparentBitmap=await createImageBitmap(transparent);
                  same([transparentBitmap.width,transparentBitmap.height],[4,3],'PNG export current dimensions');
                  output.width=4;output.height=3;output.getContext('2d').drawImage(transparentBitmap,0,0);
                  assert([...output.getContext('2d').getImageData(0,0,4,3).data].filter((_,i)=>i%4===3).every(alpha=>alpha===0),'PNG transparency preserved');
                  transparentBitmap.close();engine.undo();assert(engine.isOriginal,'undo crop after true reset');engine.destroy();

                  engine=await CaptureImage.create(original);
                  engine.crop({x:6,y:5,width:-3,height:-2});same(size(engine),[3,2],'reverse rectangle normalized');
                  same(pixel(engine,0,0),[60,90,50,255],'reverse crop pixels');
                  engine.undo();engine.crop({x:-2,y:-2,width:5,height:5});same(size(engine),[3,3],'crop clamped to image');engine.destroy();

                  engine=await CaptureImage.create(original);
                  assert(engine.mask({x:1,y:1,width:0,height:2})===false,'zero mask no-op');
                  assert(engine.mask({x:20,y:20,width:2,height:2})===false,'outside mask no-op');
                  engine.mask({x:7.8,y:5.8,width:-4.6,height:-2.6,color:'#00f'});
                  engine.render(output);
                  for(let y=3;y<6;y++)for(let x=3;x<8;x++){
                    same([...output.getContext('2d').getImageData(x,y,1,1).data],[0,0,255,255],'reversed fractional mask fully covers transparent source');
                  }
                  same(pixel(engine,2,3),[40,90,50,255],'mask leaves outside unchanged');
                  assert(cleanPixel(engine,5,4)[3]===0,'clean view removes mask and restores source transparency');
                  engine.undo();assert(pixel(engine,5,4)[3]===0,'undo mask restores transparency');
                  engine.redo();same(pixel(engine,5,4),[0,0,255,255],'redo mask restores opaque coverage');
                  for(const invalidColor of ['#ffffff00','rgba(255,255,255,0)','transparent','invalid']){
                    engine.mask({x:0,y:0,width:1,height:1,color:invalidColor});
                    same(pixel(engine,0,0),[0,0,0,255],'alpha or invalid mask color falls back to opaque black');engine.undo();
                  }
                  engine.destroy();

                  engine=await CaptureImage.create(original);
                  let reference=await CaptureImage.create(original);
                  engine.mask({x:0,y:0,width:8,height:6,color:'#abcdef'});
                  engine.line({x1:0,y1:2,x2:8,y2:2,width:2,color:'#00ff00'});
                  engine.text({x:1,y:1,text:'A',size:3,color:'#ff0000'});
                  for(const operation of [value=>value.crop({x:2,y:1,width:5,height:4}),value=>value.rotate(),value=>value.crop({x:1,y:1,width:2,height:3})]){
                    operation(engine);operation(reference);
                  }
                  same(size(engine),size(reference),'clean view keeps crop rotation dimensions');
                  same(pixels(engine,{annotations:false}),pixels(reference),'clean view removes all annotation kinds but keeps geometry');
                  const firstAnnotated=await engine.toBlob(),firstClean=await engine.toBlob({annotations:false});
                  const firstShown=pixels(engine),firstRevealed=pixels(reference);
                  engine.destroy();reference.destroy();
                  engine=await CaptureImage.create(firstAnnotated,{originalBlob:original,cleanBlob:firstClean});
                  same(pixels(engine),firstShown,'reopen retains saved annotations');
                  same(pixels(engine,{annotations:false}),firstRevealed,'reopen reveals saved same-geometry clean image');
                  reference=await CaptureImage.create(firstClean);
                  engine.mask({x:0,y:0,width:2,height:2,color:'#112233'});
                  engine.rotate();reference.rotate();
                  engine.crop({x:0,y:1,width:2,height:1});reference.crop({x:0,y:1,width:2,height:1});
                  same(pixels(engine,{annotations:false}),pixels(reference),'second edit hides old and new annotations after geometry');
                  const secondAnnotated=await engine.toBlob(),secondClean=await engine.toBlob({annotations:false});
                  const secondShown=pixels(engine),secondRevealed=pixels(reference);
                  engine.destroy();reference.destroy();
                  engine=await CaptureImage.create(secondAnnotated,{originalBlob:original,cleanBlob:secondClean});
                  same(pixels(engine),secondShown,'second reopen retains all annotations');
                  same(pixels(engine,{annotations:false}),secondRevealed,'second reopen reveals clean geometry');
                  engine.reset();reference=await CaptureImage.create(original);
                  assert(engine.isOriginal,'reset remains original with separate clean source');
                  same(pixels(engine),pixels(reference),'reset restores true original pixels');
                  same(pixels(engine,{annotations:false}),pixels(reference),'reset clean view uses true original too');
                  engine.undo();same(pixels(engine),secondShown,'undo reset restores saved annotated image');
                  same(pixels(engine,{annotations:false}),secondRevealed,'undo reset restores saved clean image');
                  engine.redo();engine.mask({x:4,y:3,width:4,height:3,color:'#ffffff'});
                  assert(!engine.isOriginal,'new mask after reset changes original state');
                  same(pixels(engine,{annotations:false}),pixels(reference),'mask after reset reveals true original');
                  engine.undo();assert(engine.isOriginal,'undo mask returns to original');engine.redo();
                  same(pixel(engine,5,4),[255,255,255,255],'redo mask after reset');engine.destroy();reference.destroy();
                  let mismatchRejected=false;
                  try{await CaptureImage.create(original,{cleanBlob:edited});}catch(error){mismatchRejected=/크기/.test(error.message);}
                  assert(mismatchRejected,'mismatched clean geometry rejected safely');

                  engine=await CaptureImage.create(blank);
                  engine.text({x:10,y:12,text:'A\nB',color:'#ff0000',size:20});engine.render(output);
                  const data=output.getContext('2d').getImageData(0,0,128,100).data;
                  const hasInk=(from,to)=>{for(let y=from;y<to;y++)for(let x=0;x<128;x++)if(data[(y*128+x)*4+3])return true;return false;};
                  assert(hasInk(12,36)&&hasInk(38,64),'multiline text preserves line separation');
                  assert(!hasInk(0,12),'text top baseline matches placement');engine.undo();
                  assert(pixel(engine,20,20)[3]===0,'undo text restores transparency');engine.redo();
                  engine.text({x:10,y:65,text:'Study note 한글 메모',color:'#2233aa',size:14});
                  const attached=document.createElement('canvas');document.body.appendChild(attached);
                  engine.render(attached);assert(engine.language==='ko'&&attached.lang==='ko','preview locale fixed explicitly');
                  const preview=attached.getContext('2d').getImageData(0,0,engine.width,engine.height).data;
                  const textPNG=await engine.toBlob(),textBitmap=await createImageBitmap(textPNG);
                  const detached=document.createElement('canvas');detached.width=engine.width;detached.height=engine.height;
                  detached.getContext('2d').drawImage(textBitmap,0,0);
                  const saved=detached.getContext('2d').getImageData(0,0,engine.width,engine.height).data;
                  assert(preview.length===saved.length&&preview.every((channel,index)=>channel===saved[index]),'attached Korean-locale text preview and saved PNG must be pixel-identical');
                  textBitmap.close();attached.remove();attached.width=0;attached.height=0;detached.width=0;detached.height=0;
                  assert(engine.text({x:0,y:0,text:'  '})===false,'empty text no-op');
                  engine.destroy();assert(!engine.canUndo&&!engine.canRedo&&!engine.isOriginal,'destroyed history flags');
                  let rejected=false;try{engine.render(output);}catch(error){rejected=true;}assert(rejected,'destroyed engine rejects render');

                  const nativeBitmap=window.createImageBitmap,nativeCreate=URL.createObjectURL,nativeRevoke=URL.revokeObjectURL;
                  let created=0,revoked=0;
                  window.createImageBitmap=undefined;
                  URL.createObjectURL=function(...args){created++;return nativeCreate.apply(this,args);};
                  URL.revokeObjectURL=function(...args){revoked++;return nativeRevoke.apply(this,args);};
                  try{
                    engine=await CaptureImage.create(original);
                    same(pixel(engine,1,1),[20,30,50,255],'Image fallback pixels');engine.destroy();
                    assert(created===1&&revoked===1,'fallback object URL released');
                    engine=await CaptureImage.create(original,{originalBlob:original.slice(0,original.size,original.type),cleanBlob:original.slice(0,original.size,original.type)});
                    engine.mask({x:4,y:3,width:4,height:3,color:'#ffffff'});
                    assert(cleanPixel(engine,5,4)[3]===0,'fallback clean source keeps transparency');engine.destroy();
                    assert(created===4&&revoked===4,'all distinct source fallback URLs released');
                  }finally{window.createImageBitmap=nativeBitmap;URL.createObjectURL=nativeCreate;URL.revokeObjectURL=nativeRevoke;}

                  engine=await CaptureImage.create(blank);
                  engine.mask({x:10,y:10,width:24,height:16,color:'#123456'});const maskId=engine.lastObjectId;
                  engine.line({x1:70,y1:10,x2:110,y2:16,width:3,color:'#009900'});const lineId=engine.lastObjectId;
                  engine.stroke({points:[{x:15,y:60},{x:25,y:75},{x:40,y:80}],width:3,color:'#cc00aa'});const strokeId=engine.lastObjectId;
                  engine.text({x:50,y:30,text:'한글 A',size:14,color:'#3344cc'});const textId=engine.lastObjectId;
                  const imageId=await engine.addImage(await blob('semi.png'),{x:80,y:65,width:32,height:24});
                  const ids=[maskId,lineId,strokeId,textId,imageId];
                  assert(new Set(ids).size===5&&ids.every(id=>typeof id==='string'),'every object has stable unique ID');
                  same(engine.getObjects().map(object=>object.kind),['mask','line','stroke','text','image'],'all annotation types retained');
                  assert(engine.hitTest(90,75)===imageId&&engine.hitTest(1,1)===null,'topmost bounding box hit test');
                  const maskBefore=engine.getObject(maskId),previewBounds={...maskBefore,x:maskBefore.x+5,width:maskBefore.width*1.5};
                  assert(engine.previewObject(maskId,previewBounds),'temporary preview accepted');
                  assert(engine.getObject(maskId).x===15,'preview exposes temporary bounds');
                  const previewBundle=await engine.exportProject();
                  assert(previewBundle.document.objects.find(object=>object.id===maskId).matrix[4]===0,'export excludes uncommitted drag preview');
                  engine.previewObject(maskId,null);same(engine.getObject(maskId),maskBefore,'clearing preview restores committed bounds');
                  assert(engine.updateObject(maskId,previewBounds),'move resize commits');
                  engine.undo();same(engine.getObject(maskId),maskBefore,'one undo restores entire move resize');
                  engine.redo();assert(engine.getObject(maskId).x===15,'redo restores transform');
                  for(const id of ids){const rect=engine.getObject(id);assert(engine.updateObject(id,{x:rect.x+1,y:rect.y+1,width:rect.width*.9,height:rect.height*.9}),'every object kind can move resize');}
                  const imageBeforeDelete=engine.getObject(imageId);
                  engine.deleteObject(imageId);assert(!engine.getObject(imageId),'delete retained image');engine.undo();same(engine.getObject(imageId),imageBeforeDelete,'undo delete restores object identity and bounds');
                  engine.redo();engine.undo();
                  engine.crop({x:2,y:2,width:124,height:96});engine.rotate();engine.crop({x:0,y:0,width:90,height:120});
                  const sceneShown=pixels(engine),sceneClean=pixels(engine,{annotations:false}),sceneObjects=engine.getObjects();
                  assert(sceneObjects.length===5&&sceneClean.every(value=>value===0),'geometry preserves objects and clean transparent background');
                  const scenePNG=await engine.toBlob(),bundle=await engine.exportProject();
                  assert(bundle.cleanBlob===bundle.baseBlob,'clean project background reuses same Blob');
                  assert(CaptureImage.validateProject(bundle.document,bundle.assets),'exported schema validates');
                  assert(bundle.assets.length===1&&bundle.assets[0].blob.type==='image/png','embedded image canonical PNG asset');
                  const savedDocument=JSON.stringify(bundle.document);engine.destroy();
                  engine=await CaptureImage.create(scenePNG,{project:bundle.document,baseBlob:bundle.baseBlob,assets:bundle.assets,cleanBlob:bundle.cleanBlob,originalBlob:blank});
                  assert(!engine.canUndo&&!engine.canRedo,'reopened scene starts clean history');
                  same(engine.getObjects(),sceneObjects,'reopen preserves every ID and transformed bounds');
                  same(pixels(engine),sceneShown,'reopen renders base plus retained objects exactly once');
                  same(pixels(engine,{annotations:false}),sceneClean,'reopen clean view keeps current geometry');
                  const reexport=await engine.exportProject();assert(JSON.stringify(reexport.document)===savedDocument,'unchanged scene export remains stable');
                  for(const id of ids){const object=engine.getObject(id);assert(object,'saved object remains individually selectable');engine.updateObject(id,{x:object.x+2,y:object.y+1,width:object.width*1.1,height:object.height*.8});engine.undo();same(pixels(engine),sceneShown,'undo saved object edit restores exact pixels');}
                  engine.deleteObject(imageId);assert((await engine.exportProject()).assets.length===0,'deleted image assets omitted from export');engine.undo();
                  engine.reset();assert(engine.isOriginal&&!engine.getObjects().length,'reset clears all retained objects');engine.undo();same(pixels(engine),sceneShown,'undo reset restores full retained scene');engine.destroy();
                  const malformed=JSON.parse(savedDocument);malformed.objects[0].matrix=Array(6);assert(!CaptureImage.validateProject(malformed,bundle.assets),'sparse matrices rejected');
                  const extra=JSON.parse(savedDocument);extra.objects[0].script='invalid';assert(!CaptureImage.validateProject(extra,bundle.assets),'unknown object fields rejected');

                  const semi=await blob('semi.png');engine=await CaptureImage.create(semi,{originalBlob:original,cleanBlob:original});
                  reference=await CaptureImage.create(semi);const transparentLegacy=pixels(reference);reference.destroy();
                  assert(engine.getObjects().length===1&&engine.getObjects()[0].label==='이전 주석','legacy annotations migrate into labelled retained image');
                  same(pixels(engine),transparentLegacy,'legacy eraser and paint retain exact semi-transparent pixels');
                  reference=await CaptureImage.create(original);same(pixels(engine,{annotations:false}),pixels(reference),'legacy migration preserves exact clean background');reference.destroy();
                  const legacyPNG=await engine.toBlob(),legacyBundle=await engine.exportProject(),legacyId=engine.getObjects()[0].id;
                  assert(legacyBundle.assets.length===2&&legacyBundle.document.objects[0].data.eraseAssetId,'transparent legacy migration exports eraser asset');engine.destroy();
                  engine=await CaptureImage.create(legacyPNG,{project:legacyBundle.document,baseBlob:legacyBundle.baseBlob,cleanBlob:legacyBundle.cleanBlob,assets:legacyBundle.assets,originalBlob:original});
                  same(pixels(engine),transparentLegacy,'transparent legacy scene reopens exactly');
                  const legacyBounds=engine.getObject(legacyId);engine.updateObject(legacyId,{...legacyBounds,x:legacyBounds.x+1});engine.undo();same(pixels(engine),transparentLegacy,'legacy layer is individually movable and undoable');engine.destroy();

                  const layer=await blob('layer.png');engine=await CaptureImage.create(blank);
                  for(let index=0;index<6;index++){await engine.addImage(layer,{x:0,y:0,width:20,height:20});engine.undo();}
                  assert(!engine.getObjects().length&&engine.canRedo,'discarded image branches release asset budget');
                  engine.redo();assert(engine.getObjects().length===1,'retained redo still owns image asset');engine.destroy();

                  engine=await CaptureImage.create(blank);
                  const nativeDecode=window.createImageBitmap;let closeCount=0;
                  window.createImageBitmap=async function(...args){const image=await nativeDecode.apply(this,args),close=image.close.bind(image);image.close=()=>{closeCount++;close();};return image;};
                  try{const pending=engine.addImage(original);engine.destroy();let cancelled=false;try{await pending;}catch(error){cancelled=/닫혔/.test(error.message);}assert(cancelled&&closeCount===1,'late inserted image decode released after editor closes');}
                  finally{window.createImageBitmap=nativeDecode;}

                  engine=await CaptureImage.create(await blob('large.png'));
                  assert(engine.scaled,'oversized source reports downsizing');
                  assert(engine.width*engine.height<=16000000&&Math.max(engine.width,engine.height)<=8192,'source size bounded');
                  same([engine.sourceWidth,engine.sourceHeight],[5000,4000],'original source dimensions exposed');
                  const largeSize=size(engine);const exported=await engine.toBlob(),largeBitmap=await createImageBitmap(exported);
                  same([largeBitmap.width,largeBitmap.height],largeSize,'bounded source exports exact edited dimensions');
                  largeBitmap.close();engine.destroy();
                  const large=await blob('large.png');
                  engine=await CaptureImage.create(large,{originalBlob:large.slice(0,large.size,large.type),cleanBlob:large.slice(0,large.size,large.type)});
                  assert(engine.scaled&&engine.width*engine.height*3<=16000000,'three decoded sources share16MP budget');
                  const scaledPixel=pixel(engine,100,100),scaledSize=size(engine);
                  engine.mask({x:99,y:99,width:3,height:3,color:'#00ff00'});
                  same(pixel(engine,100,100),[0,255,0,255],'scaled mask remains fully opaque');
                  same(cleanPixel(engine,100,100),scaledPixel,'scaled clean source aligns with annotated source');
                  engine.rotate();engine.crop({x:10,y:20,width:100,height:80});
                  same(size(engine),[100,80],'scaled clean geometry updates');
                  same(pixel(engine,50,40),cleanPixel(engine,50,40),'scaled clean transform aligns after rotate crop');
                  engine.undo();engine.undo();same(size(engine),scaledSize,'scaled geometry undo');engine.destroy();
                  const largeEdited=await blob('large-edited.png');
                  engine=await CaptureImage.create(largeEdited,{originalBlob:large,cleanBlob:large});
                  assert(engine.legacyFlattened&&!engine.getObjects().length,'oversized transparent legacy diff safely keeps baked base');
                  const fallbackShown=pixel(engine,20,20),fallbackClean=cleanPixel(engine,20,20);
                  assert(JSON.stringify(fallbackShown)!==JSON.stringify(fallbackClean),'fallback still reveals distinct existing clean source');
                  engine.mask({x:1,y:1,width:10,height:10,color:'#ffffff'});engine.crop({x:0,y:0,width:100,height:80});
                  const fallbackObjects=engine.getObjects(),fallbackPNG=await engine.toBlob(),fallbackProject=await engine.exportProject();
                  assert(fallbackProject.baseBlob!==fallbackProject.cleanBlob,'baked fallback exports distinct true clean PNG');engine.destroy();
                  engine=await CaptureImage.create(fallbackPNG,{project:fallbackProject.document,baseBlob:fallbackProject.baseBlob,cleanBlob:fallbackProject.cleanBlob,assets:fallbackProject.assets,originalBlob:large});
                  same(engine.getObjects(),fallbackObjects,'fallback new objects reopen editable');
                  same(pixel(engine,20,20),fallbackShown,'fallback saved baked pixels preserved');
                  same(cleanPixel(engine,20,20),fallbackClean,'fallback true clean reveal survives save reopen');engine.destroy();output.width=0;output.height=0;
                  return {initialRotation:true,cropBeforeAndAfterAnnotations:true,undoRedoAndBranching:true,trueOriginalReset:true,
                    multilineText:true,previewExportTextIdentical:true,transparentPNG:true,fallbackURLCleanup:true,source16MPBound:true,
                    opaqueMasks:true,cleanViewGeometry:true,multipleSavedEditsCleanView:true,cleanSourceResetHistory:true,scaledCleanAlignment:true,
                    retainedObjects:true,allObjectKindsMoveResize:true,projectExactReopen:true,canonicalImageAssets:true,discardedAssetCleanup:true,lateImageDecodeCleanup:true,transparentLegacyMigration:true,legacyFallbackCleanReopen:true};
                }""")
                page.goto(f"http://127.0.0.1:{server.server_port}/__image_test/media-harness", wait_until="load")
                page.evaluate("""async()=>{
                  window.__renderDelay=250;
                  const blob=await(await fetch('/__image_test/pages.pdf')).blob();
                  window.handle=await CaptureMedia.mount(document.getElementById('host'),{kind:'pdf',title:'Local PDF'},blob);
                }""")
                page.wait_for_function("window.__pdfLifecycle.started.includes(1)")
                page.locator(".cn-pdf-page").last.scroll_into_view_if_needed()
                page.wait_for_function("window.__pdfLifecycle.cancelled.includes(1)")
                page.wait_for_function("window.__pdfLifecycle.cleaned.includes(1)", timeout=3000)
                page.wait_for_function("document.querySelectorAll('.cn-pdf-canvas')[19].dataset.rendered==='true'")
                assert page.locator(".cn-pdf-canvas").first.evaluate("canvas=>canvas.width===1")
                page.evaluate("handle.rotate(90);document.getElementById('scroll').style.width='310px';handle.rotate(270)")
                page.locator(".cn-pdf-page").first.scroll_into_view_if_needed()
                page.wait_for_function("document.querySelector('.cn-pdf-canvas').dataset.rendered==='true'")
                assert page.locator(".cn-pdf-page-box").first.evaluate("e=>e.clientWidth===310&&e.clientHeight<e.clientWidth")
                page.evaluate("handle.destroy();handle.destroy()")
                assert page.locator(".cn-media-surface").count() == 0
                assert page.evaluate("window.__pdfLifecycle.destroyed") == 1
                result["pdfCancelledRenderCleanup"] = True
                result["pdfResizeRotateDestroy"] = True
                page.evaluate("""async()=>{
                  const assert=(value,message)=>{if(!value)throw Error(message);};
                  const host=document.getElementById('host');
                  const nativeCreate=URL.createObjectURL,nativeRevoke=URL.revokeObjectURL;
                  let created=0,revoked=0;
                  URL.createObjectURL=function(...args){created++;return nativeCreate.apply(this,args);};
                  URL.revokeObjectURL=function(...args){revoked++;return nativeRevoke.apply(this,args);};
                  try{
                    const image=await(await fetch('/__image_test/original.png')).blob();
                    for(let index=0;index<10;index++){
                      const handle=await CaptureMedia.mount(host,{kind:'image',title:'Repeat image'},image);
                      handle.rotate(90);handle.destroy();handle.destroy();
                    }
                    const broken=await CaptureMedia.mount(host,{kind:'image',title:'Broken'},new Blob(['invalid image']));
                    assert(broken.error&&host.querySelector('a[download]'),'invalid image keeps download fallback');
                    broken.destroy();
                    assert(created===revoked&&created===12,'every image and fallback URL revoked exactly once');
                    const pdf=await(await fetch('/__image_test/pages.pdf')).blob();
                    for(let index=0;index<3;index++){
                      const handle=await CaptureMedia.mount(host,{kind:'pdf',title:'Repeat PDF'},pdf);
                      handle.destroy();
                    }
                    assert(window.__pdfLifecycle.destroyed===4&&!host.children.length,'repeat PDF mounts destroy all loading tasks');
                  }finally{URL.createObjectURL=nativeCreate;URL.revokeObjectURL=nativeRevoke;}
                }""")
                result["mediaRepeatedOpenDestroy"] = True
                result["mediaURLCleanup"] = True
                assert all(url.startswith((f"http://127.0.0.1:{server.server_port}/", "blob:")) for url in requests), requests
                result["pdfLocalAssetsOnly"] = True
                assert not errors, errors
                print(json.dumps({"passed": True, **result, "pageErrors": errors}))
                browser.close()
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    main()
