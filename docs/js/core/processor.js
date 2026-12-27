const MAX_SPARE_BYTES=268435456,PIXEL_WORKER_CODE=`
        const permutePixelsByCurve = ${permutePixelsByCurve.toString()};
        const unpackCurve = ${unpackCurve.toString()};

        // \u66F2\u7EBF\u6309\u5C3A\u5BF8\u7F13\u5B58\uFF0C\u4E3B\u7EBF\u7A0B\u53EA\u4F20\u7D27\u51D1\u7F16\u7801\uFF0C\u540C\u4E00\u5C3A\u5BF8\u53EA\u5728 Worker \u5185\u89E3\u5305\u4E00\u6B21
        var curve = null;
        var offset = 0;
        var offscreenUnsupported = typeof OffscreenCanvas !== 'function' ||
            typeof createImageBitmap !== 'function' ||
            typeof ImageData !== 'function' ||
            typeof OffscreenCanvas.prototype.convertToBlob !== 'function';
        var imageCanvas = null;
        var imageCtx = null;
        var imageOutData = null;
        var imageDstU32 = null;
        var imageWidth = 0;
        var imageHeight = 0;

        function releaseImageResources() {
            imageCanvas = null;
            imageCtx = null;
            imageOutData = null;
            imageDstU32 = null;
            imageWidth = 0;
            imageHeight = 0;
        }

        function getImageResources(width, height) {
            if (imageCanvas && imageCtx && imageOutData && imageDstU32 &&
                imageWidth === width && imageHeight === height) {
                return { canvas: imageCanvas, ctx: imageCtx, outData: imageOutData, dstU32: imageDstU32 };
            }
            releaseImageResources();
            var canvas = new OffscreenCanvas(width, height);
            var ctx = canvas.getContext('2d', { willReadFrequently: true, premultipliedAlpha: false });
            if (!ctx) throw new Error('OffscreenCanvas 2d context unavailable');
            var outData = new ImageData(width, height);
            imageCanvas = canvas;
            imageCtx = ctx;
            imageOutData = outData;
            imageDstU32 = new Uint32Array(outData.data.buffer);
            imageWidth = width;
            imageHeight = height;
            return { canvas: canvas, ctx: ctx, outData: outData, dstU32: imageDstU32 };
        }

        async function processImageMessage(data, curveForTask, offsetForTask) {
            if (offscreenUnsupported) {
                self.postMessage({ error: 'OffscreenCanvas pipeline unavailable', code: 'OFFSCREEN_UNSUPPORTED' });
                return;
            }
            var bitmap = null;
            try {
                bitmap = await createImageBitmap(data.blob, { premultiplyAlpha: 'none' });
                if (bitmap.width !== data.width || bitmap.height !== data.height) {
                    var sizeError = new Error('image size mismatch');
                    sizeError.code = 'SIZE_MISMATCH';
                    throw sizeError;
                }
                var width = data.width;
                var height = data.height;
                var resources = getImageResources(width, height);
                var canvas = resources.canvas;
                var ctx = resources.ctx;
                ctx.clearRect(0, 0, width, height);
                ctx.drawImage(bitmap, 0, 0);
                bitmap.close();
                bitmap = null;

                var imgData = ctx.getImageData(0, 0, width, height);
                var srcU32 = new Uint32Array(imgData.data.buffer, imgData.data.byteOffset, width * height);
                var outImageData = resources.outData;
                var dstU32 = resources.dstU32;
                permutePixelsByCurve(srcU32, dstU32, curveForTask, offsetForTask, data.encrypt);
                ctx.putImageData(outImageData, 0, 0);
                var blob = await canvas.convertToBlob({ type: 'image/png' });
                self.postMessage({ blob: blob });
            } catch (err) {
                releaseImageResources();
                self.postMessage({ error: String((err && err.message) || err), code: (err && err.code) || '' });
            } finally {
                if (bitmap) bitmap.close();
            }
        }

        self.onmessage = function(e) {
            var data = e.data;
            if (data.curve) {
                curve = unpackCurve(data.curve);
                offset = data.offset;
            }

            if (data.mode === 'releaseImageResources') {
                releaseImageResources();
                if (data.releaseCurve) {
                    curve = null;
                    offset = 0;
                }
                return;
            }

            if (data.mode === 'image') {
                processImageMessage(data, curve, offset);
                return;
            }

            var srcBuffer = data.srcBuffer;
            var totalPixels = data.totalPixels;
            var encrypt = data.encrypt;
            var needBytes = totalPixels * 4;

            // \u590D\u7528\u4E3B\u7EBF\u7A0B\u4E0A\u4E00\u8F6E\u5F52\u8FD8\u7684\u8F93\u51FA\u7F13\u51B2\uFF1A\u7701\u6389\u6BCF\u6B21 205 MB \u7684\u5206\u914D\u4E0E\u7F3A\u9875
            var recycle = data.recycleBuffer;
            var dstBuffer = (recycle && recycle.byteLength === needBytes) ? recycle : new ArrayBuffer(needBytes);

            var srcU32 = new Uint32Array(srcBuffer);
            var dstU32 = new Uint32Array(dstBuffer);

            permutePixelsByCurve(srcU32, dstU32, curve, offset, encrypt);

            // Transferable \u56DE\u4F20 dstBuffer\uFF0C\u96F6\u62F7\u8D1D
            self.postMessage({ dstBuffer: dstBuffer }, [dstBuffer]);
        };
    `;class Semaphore{constructor(e){this.max=e,this.count=0,this.queue=[]}acquire(){return this.count<this.max?(this.count++,Promise.resolve()):new Promise(function(e){this.queue.push(e)}.bind(this))}release(){this.count--;const e=this.queue.shift();e&&(this.count++,e())}}function getDefaultThreadCount(){return Math.max(1,navigator.hardwareConcurrency||4)}let threadCount=getDefaultThreadCount();function normalizeThreadCount(s){const e=getDefaultThreadCount(),r=typeof s=="number"?s:parseInt(String(s??""),10);return Number.isFinite(r)?Math.min(e,Math.max(1,Math.trunc(r))):e}function setThreadCount(s){return threadCount=normalizeThreadCount(s),threadCount}function getWorkerThreadCount(){return Math.max(0,normalizeThreadCount(threadCount)-1)}class WorkerPool{constructor(e){this.size=Math.max(0,e),this._blobUrl=null,this.workers=[],this.queue=[],this._spare=null,this._imageReleaseTimer=null,this._failed=!1,this.size>0?this._init():this._failed=!0}_takeSpare(e){const r=this._spare;return r&&r.bytes===e?(this._spare=null,r.buffer):null}recycle(e){!e||e.byteLength>268435456||(this._spare={bytes:e.byteLength,buffer:e})}_init(){if(this._failed=!1,!BrowserSupport.canTry("base")){this._failed=!0;return}try{const e=new Blob([PIXEL_WORKER_CODE],{type:"application/javascript"});this._blobUrl=URL.createObjectURL(e);for(let r=0;r<this.size;r++)try{const a=new Worker(this._blobUrl);this.workers.push({worker:a,busy:!1,curveKey:null,imageCache:!1})}catch{BrowserSupport.disable("base"),this._failed=!0,this.terminate();return}this.workers.length>0&&BrowserSupport.markAvailable("base")}catch{BrowserSupport.disable("base"),this._failed=!0,this.terminate()}}get failed(){return this._failed}_findIdleWorker(e){let r=null;for(let a=0;a<this.workers.length;a++){const i=this.workers[a];if(!i.busy){if(i.curveKey===e)return i;r||(r=i)}}return r}process(e){const r=this;return new Promise(function(a,i){const n=r._findIdleWorker(e.key);n?r._dispatch(n,e,a,i):r.queue.push({task:e,resolve:a,reject:i})})}processImage(e){const r=this,a=Object.assign({},e,{mode:"image"});return new Promise(function(i,n){const o=r._findIdleWorker(a.key);o?r._dispatch(o,a,i,n):r.queue.push({task:a,resolve:i,reject:n})})}_dispatch(e,r,a,i){const n=this;e.busy=!0,e.worker.onmessage=function(h){e.busy=!1;const l=h.data;if(l&&l.error){const p=new Error(l.error);p.code=l.code||"",r.mode==="image"&&(e.imageCache=!1),i(p)}else r.mode==="image"?(e.imageCache=!0,a(l.blob)):a(l.dstBuffer);n._processQueue(),e.busy||(e.worker.onmessage=null,e.worker.onerror=null),n.queue.length===0&&n._scheduleImageResourceRelease()},e.worker.onerror=function(h){e.worker.terminate(),e.busy=!1;const l=n.workers.indexOf(e);l!==-1&&n.workers.splice(l,1),i(h),n._tryRecreateWorker(),n._processQueue()};const o=e.curveKey!==r.key,c=r.mode==="image",g=c?{mode:"image",blob:r.blob,width:r.width,height:r.height,encrypt:r.encrypt,key:r.key}:{srcBuffer:r.srcBuffer,totalPixels:r.totalPixels,encrypt:r.encrypt,key:r.key};o&&(g.curve=r.curve,g.offset=r.offset);const f=c?[]:[r.srcBuffer];if(!c){const h=this._takeSpare(r.totalPixels*4);h&&(g.recycleBuffer=h,f.push(h))}try{e.worker.postMessage(g,f),o&&(e.curveKey=r.key)}catch(h){e.worker.terminate(),e.busy=!1;const l=n.workers.indexOf(e);l!==-1&&n.workers.splice(l,1),i(h),n._tryRecreateWorker(),n._processQueue()}}_scheduleImageResourceRelease(){if(this._imageReleaseTimer)return;const e=this;this._imageReleaseTimer=setTimeout(function(){e._imageReleaseTimer=null,!(e.queue.length>0)&&e._releaseIdleImageResources()},250)}_releaseIdleImageResources(){for(let e=0;e<this.workers.length;e++){const r=this.workers[e];if(!(r.busy||!r.imageCache&&r.curveKey===null))try{r.worker.postMessage({mode:"releaseImageResources",releaseCurve:!0}),r.imageCache=!1,r.curveKey=null}catch{}}}_processQueue(){if(this.queue.length===0)return;if(this.workers.length===0){for(;this.queue.length>0;){const a=this.queue.shift();try{a.reject(new Error(t("log.msg.workerPoolExhausted")))}catch{}}return}const e=this.queue[0],r=this._findIdleWorker(e.task.key);r&&(this.queue.shift(),this._dispatch(r,e.task,e.resolve,e.reject))}_tryRecreateWorker(){if(!(this._failed||!this._blobUrl||!BrowserSupport.canTry("base")))try{const e=new Worker(this._blobUrl);this.workers.push({worker:e,busy:!1,curveKey:null,imageCache:!1})}catch{}}terminate(){this._imageReleaseTimer&&(clearTimeout(this._imageReleaseTimer),this._imageReleaseTimer=null);for(let e=0;e<this.workers.length;e++)this.workers[e].worker.terminate();this._blobUrl&&(URL.revokeObjectURL(this._blobUrl),this._blobUrl=null),this.workers=[],this.queue=[],this._spare=null}}let _workerPool=null;function getWorkerPool(){if(!_workerPool){const s=getWorkerThreadCount();_workerPool=new WorkerPool(s)}return _workerPool}function refreshWorkerPoolForThreadCount(){if(_workerPool&&_workerPool.size!==getWorkerThreadCount()){for(const s of _workerPool.workers)if(s.busy)return;_workerPool.queue.length>0||(_workerPool.terminate(),_workerPool=null)}}function canUseOffscreenPipeline(){return BrowserSupport.canTry("offscreen")}async function probeOffscreenPipeline(){if(!BrowserSupport.canTry("offscreen"))return!1;try{const s=new OffscreenCanvas(2,2),e=s.getContext("2d",{willReadFrequently:!0,premultipliedAlpha:!1});if(!e)return!1;e.fillStyle="#000",e.fillRect(0,0,2,2);const r=await s.convertToBlob({type:"image/png"}),a=await BrowserSupport.probeWorker(PIXEL_WORKER_CODE,{mode:"image",blob:r,width:2,height:2,curve:packCurve(new Uint32Array([0,1,2,3]),2,2),offset:0,encrypt:!1,key:"2x2"});return!!(a&&a.blob instanceof Blob&&a.blob.size>0)}catch{return!1}}BrowserSupport.registerProbe("offscreen",probeOffscreenPipeline);async function restoreImageData(s){const e=await storage.get(`original_${s.id}`);if(!e)throw new Error(t("error.originalMissing"));await storage.delete(`current_${s.id}`),s.scrambleLevel=0,s.format=(e.type||"image/png").replace("image/","").toUpperCase(),s.size=e.size,await updateThumbnail(s.id,e),updateImageInfo(s.id)}async function commitProcessedResult(s,e,r,a){await storage.set(`current_${s.id}`,r),s.scrambleLevel=(s.scrambleLevel||0)+(a==="encrypt"?1:-1),s.format="PNG",s.size=r.size,await updateThumbnail(s.id,r,e),updateImageInfo(s.id)}async function tryProcessImageOffscreen(s,e,r){if(e==="restore"||!r||r.failed||!canUseOffscreenPipeline())return!1;let a;try{a=await storage.getCurrent(s.id)}catch{return!1}if(!a)return!1;const i=s.width,n=s.height;let o;try{const{curve:c,offset:g}=await getCachedCurveAsync(i,n);o=await r.processImage({blob:a,width:i,height:n,curve:c,offset:g,key:i+"x"+n,encrypt:e==="encrypt"})}catch(c){return(!c||c.code!=="SIZE_MISMATCH")&&BrowserSupport.disable("offscreen"),!1}return o instanceof Blob?(BrowserSupport.markAvailable("offscreen"),await commitProcessedResult(s,null,o,e),!0):(BrowserSupport.disable("offscreen"),!1)}async function prepareImageForPixelOperation(s){const e=await storage.getCurrent(s.id);if(!e)throw new Error(t("error.dataMissing"));const r=await createImageBitmap(e,{premultiplyAlpha:"none"});let a=null,i=!1;try{a=getCanvasFromPool(r.width,r.height);const n=drawBitmapToCanvas(a,r,{willReadFrequently:!0}),o=n.getImageData(0,0,a.width,a.height);return i=!0,{bitmap:r,canvas:a,ctx:n,imgData:o}}finally{i||(a&&releaseCanvasToPool(a),r.close())}}async function processSingleImage(s,e){if(e==="restore"){await restoreImageData(s);return}if(canUseOffscreenPipeline()){const f=getWorkerPool();if(!f.failed&&await tryProcessImageOffscreen(s,e,f))return}const r=s.width,a=s.height,i=getCachedCurveAsync(r,a);i.catch(()=>{});const{bitmap:n,canvas:o,ctx:c,imgData:g}=await prepareImageForPixelOperation(s);try{const f=o.width*o.height,h=o.width===r&&o.height===a?await i:await getCachedCurveAsync(o.width,o.height),l=unpackCurve(h.curve),p=new Uint32Array(g.data.buffer,g.data.byteOffset,f),w=new ImageData(o.width,o.height),u=new Uint32Array(w.data.buffer);permutePixelsByCurve(p,u,l,h.offset,e==="encrypt"),c.putImageData(w,0,0);const d=await canvasToBlobPromise(o,"image/png");await commitProcessedResult(s,o,d,e)}finally{n&&n.close(),releaseCanvasToPool(o)}}async function processOneImageConcurrent(s,e,r){if(e==="restore"){await restoreImageData(s);return}if(await tryProcessImageOffscreen(s,e,r))return;const a=s.width,i=s.height,n=getCachedCurveAsync(a,i);n.catch(()=>{});const{bitmap:o,canvas:c,ctx:g,imgData:f}=await prepareImageForPixelOperation(s);try{const h=c.width*c.height,l=f.data.buffer,p=f.data.byteOffset===0&&f.data.byteLength===l.byteLength?l:l.slice(f.data.byteOffset,f.data.byteOffset+f.data.byteLength),{curve:w,offset:u}=c.width===a&&c.height===i?await n:await getCachedCurveAsync(c.width,c.height),d=await r.process({srcBuffer:p,curve:w,offset:u,key:c.width+"x"+c.height,encrypt:e==="encrypt",totalPixels:h}),m=new ImageData(new Uint8ClampedArray(d),c.width,c.height);g.putImageData(m,0,0);const y=await canvasToBlobPromise(c,"image/png");r.recycle(d),await commitProcessedResult(s,c,y,e)}finally{o&&o.close(),releaseCanvasToPool(c)}}async function processBatchConcurrent(s){const e=guardEmptySelection();if(!e)return null;const r=new Set(e),a=new Map(images.map(u=>[u.id,u])),i=[],n=new Set;for(let u=0;u<processOrder.length;u++){const d=processOrder[u];if(d<0||d>=images.length)continue;const m=images[d];!m||!r.has(m.id)||n.has(m.id)||(n.add(m.id),i.push(m))}for(const u of e){if(n.has(u))continue;const d=a.get(u);d&&(i.push(d),n.add(u))}if(i.length===0)return showTempStatus(t("toast.selectFirst")),null;batchStatusEl.innerHTML='<div class="loading"></div> '+t("progress.processing",{n:i.length}),startProcessingTimer(i.length,s),refreshWorkerPoolForThreadCount();const o=getWorkerPool(),c=o.failed;c&&getWorkerThreadCount()>0&&logWarn(t("log.category.worker"),t("log.msg.workerUnavailableSerial"));const g=c?null:new Semaphore(Math.max(1,o.size*2));let f=0,h=0,l=0;const p=createProgressThrottleState(),w=async function(u){const d=getImageItemEl(u.id),m=d?showProcessingOverlay(d):null;let y=!1;try{g&&(await g.acquire(),y=!0),c?await processSingleImage(u,s):await processOneImageConcurrent(u,s,o),f++}catch(v){h++,logError(u.name,t("log.msg.processFailedDetail",{msg:v.message||t("error.unknown")}))}finally{m&&m.remove(),l++;try{await updateProgressStatusThrottled(batchStatusEl,l,i.length,"action.process",p)}finally{y&&g.release()}}};if(c)for(const u of i)await w(u);else await Promise.allSettled(i.map(w));return showBatchStatus(f,h,"action.process"),!0}
