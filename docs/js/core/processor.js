const MAX_SPARE_BYTES=268435456,LARGE_TASK_PIXELS=1e7,PIXEL_WORKER_CODE=`
        const permutePixelsByCurve = ${permutePixelsByCurve.toString()};
        const unpackTemplateCurve = ${unpackTemplateCurve.toString()};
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
                // \u7F29\u7565\u56FE\u76F4\u63A5\u4ECE\u5904\u7406\u5B8C\u6210\u7684\u753B\u5E03\u751F\u6210\uFF0C\u907F\u514D\u4E3B\u7EBF\u7A0B\u628A\u521A\u7F16\u7801\u7684\u6574\u56FE PNG \u518D\u89E3\u7801\u4E00\u904D\u3002
                // \u4EFB\u4F55\u5931\u8D25\u90FD\u53EA\u8FD4\u56DE thumbBlob=null\uFF0C\u7531\u4E3B\u7EBF\u7A0B\u56DE\u9000\u5230\u5E38\u89C4\u7F29\u7565\u56FE\u8DEF\u5F84\u3002
                var thumbBlob = null;
                if (data.thumb && data.thumb.maxWidth > 0 && data.thumb.maxHeight > 0) {
                    try {
                        var thumbScale = Math.min(data.thumb.maxWidth / width, data.thumb.maxHeight / height, 1);
                        var thumbWidth = Math.max(1, Math.round(width * thumbScale));
                        var thumbHeight = Math.max(1, Math.round(height * thumbScale));
                        var thumbCanvas = new OffscreenCanvas(thumbWidth, thumbHeight);
                        var thumbCtx = thumbCanvas.getContext('2d', { premultipliedAlpha: false });
                        if (thumbCtx) {
                            thumbCtx.drawImage(canvas, 0, 0, thumbWidth, thumbHeight);
                            thumbBlob = await thumbCanvas.convertToBlob({
                                type: data.thumb.mime || 'image/webp',
                                quality: data.thumb.quality
                            });
                        }
                    } catch (_) {
                        thumbBlob = null;
                    }
                }
                self.postMessage({ blob: blob, thumbBlob: thumbBlob });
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
    `;class Semaphore{constructor(e){this.max=e,this.count=0,this.queue=[]}acquire(e=1){const r=Math.min(this.max,Math.max(1,Math.floor(e)||1));if(this.queue.length===0&&this.count+r<=this.max)return this.count+=r,Promise.resolve();const s=this;return new Promise(function(i){s.queue.push({weight:r,resolve:i}),s._drain()})}release(e=1){const r=Math.min(this.max,Math.max(1,Math.floor(e)||1));this.count=Math.max(0,this.count-r),this._drain()}_drain(){for(;this.queue.length>0;){const e=this.queue[0];if(this.count+e.weight>this.max)break;this.queue.shift(),this.count+=e.weight,e.resolve()}}}function getBatchTaskWeight(a,e){const r=a.width*a.height;return Math.min(e,r>1e7?2:1)}function getDefaultThreadCount(){return Math.max(1,navigator.hardwareConcurrency||4)}let threadCount=getDefaultThreadCount();function normalizeThreadCount(a){const e=getDefaultThreadCount(),r=typeof a=="number"?a:parseInt(String(a??""),10);return Number.isFinite(r)?Math.min(e,Math.max(1,Math.trunc(r))):e}function setThreadCount(a){return threadCount=normalizeThreadCount(a),threadCount}function getWorkerThreadCount(){return Math.max(0,normalizeThreadCount(threadCount)-1)}class WorkerPool{constructor(e){this.size=Math.max(0,e),this._blobUrl=null,this.workers=[],this.queue=[],this._spare=null,this._imageReleaseTimer=null,this._failed=!1,this.size>0?this._init():this._failed=!0}_takeSpare(e){const r=this._spare;return r&&r.bytes===e?(this._spare=null,r.buffer):null}recycle(e){!e||e.byteLength>268435456||(this._spare={bytes:e.byteLength,buffer:e})}releaseSpareBuffer(){this._spare=null}_init(){if(this._failed=!1,!BrowserSupport.canTry("base")){this._failed=!0;return}try{const e=new Blob([PIXEL_WORKER_CODE],{type:"application/javascript"});this._blobUrl=URL.createObjectURL(e);for(let r=0;r<this.size;r++)try{const s=new Worker(this._blobUrl);this.workers.push({worker:s,busy:!1,curveKey:null,imageCache:!1})}catch{BrowserSupport.disable("base"),this._failed=!0,this.terminate();return}this.workers.length>0&&BrowserSupport.markAvailable("base")}catch{BrowserSupport.disable("base"),this._failed=!0,this.terminate()}}get failed(){return this._failed}_findIdleWorker(e){let r=null;for(let s=0;s<this.workers.length;s++){const i=this.workers[s];if(!i.busy){if(i.curveKey===e)return i;r||(r=i)}}return r}process(e){const r=this;return new Promise(function(s,i){const n=r._findIdleWorker(e.key);n?r._dispatch(n,e,s,i):(r.queue.push({task:e,resolve:s,reject:i}),r._processQueue())})}processImage(e){const r=this,s=Object.assign({},e,{mode:"image"});return new Promise(function(i,n){const o=r._findIdleWorker(s.key);o?r._dispatch(o,s,i,n):(r.queue.push({task:s,resolve:i,reject:n}),r._processQueue())})}_dispatch(e,r,s,i){const n=this;e.busy=!0,e.worker.onmessage=function(c){e.busy=!1;const u=c.data;if(u&&u.error){const g=new Error(u.error);g.code=u.code||"",r.mode==="image"&&(e.imageCache=!1),i(g)}else r.mode==="image"?(e.imageCache=!0,s({blob:u.blob,thumbBlob:u.thumbBlob||null})):s(u.dstBuffer);n._processQueue(),e.busy||(e.worker.onmessage=null,e.worker.onerror=null),n.queue.length===0&&n._scheduleImageResourceRelease()},e.worker.onerror=function(c){e.worker.terminate(),e.busy=!1;const u=n.workers.indexOf(e);u!==-1&&n.workers.splice(u,1),i(c),n._tryRecreateWorker(),n.workers.length===0&&(n._failed=!0),n._processQueue()};const o=e.curveKey!==r.key,l=r.mode==="image",m=l?{mode:"image",blob:r.blob,width:r.width,height:r.height,encrypt:r.encrypt,key:r.key,thumb:r.thumb||null}:{srcBuffer:r.srcBuffer,totalPixels:r.totalPixels,encrypt:r.encrypt,key:r.key};o&&(m.curve=r.curve,m.offset=r.offset);const f=l?[]:[r.srcBuffer];if(!l){const c=this._takeSpare(r.totalPixels*4);c&&(m.recycleBuffer=c,f.push(c))}try{e.worker.postMessage(m,f),o&&(e.curveKey=r.key)}catch(c){e.worker.terminate(),e.busy=!1;const u=n.workers.indexOf(e);u!==-1&&n.workers.splice(u,1),i(c),n._tryRecreateWorker(),n.workers.length===0&&(n._failed=!0),n._processQueue()}}_scheduleImageResourceRelease(){if(this._imageReleaseTimer)return;const e=this;this._imageReleaseTimer=setTimeout(function(){e._imageReleaseTimer=null,!(e.queue.length>0)&&e._releaseIdleImageResources()},250)}_releaseIdleImageResources(){for(let e=0;e<this.workers.length;e++){const r=this.workers[e];if(!(r.busy||!r.imageCache&&r.curveKey===null))try{r.worker.postMessage({mode:"releaseImageResources",releaseCurve:!0}),r.imageCache=!1,r.curveKey=null}catch{}}}_processQueue(){if(this.queue.length===0)return;if(this.workers.length===0){for(this._failed||this._tryRecreateWorker(),this.workers.length===0&&(this._failed=!0);this.queue.length>0;){const s=this.queue.shift();try{s.reject(new Error(t("log.worker.poolExhausted")))}catch{}}return}const e=this.queue[0],r=this._findIdleWorker(e.task.key);r&&(this.queue.shift(),this._dispatch(r,e.task,e.resolve,e.reject))}_tryRecreateWorker(){if(!(this._failed||!this._blobUrl||!BrowserSupport.canTry("base")))try{const e=new Worker(this._blobUrl);this.workers.push({worker:e,busy:!1,curveKey:null,imageCache:!1})}catch{}}terminate(){this._imageReleaseTimer&&(clearTimeout(this._imageReleaseTimer),this._imageReleaseTimer=null);for(let e=0;e<this.workers.length;e++)this.workers[e].worker.terminate();this._blobUrl&&(URL.revokeObjectURL(this._blobUrl),this._blobUrl=null),this.workers=[],this.queue=[],this._spare=null}}let _workerPool=null,workerFallbackWarned=!1;function getWorkerPool(){if(!_workerPool){const a=getWorkerThreadCount();_workerPool=new WorkerPool(a)}return _workerPool}function refreshWorkerPoolForThreadCount(){if(!_workerPool)return;const a=getWorkerThreadCount(),e=_workerPool.size!==a,r=a>0&&_workerPool.failed&&_workerPool.workers.length===0&&BrowserSupport.canTry("base");if(!(!e&&!r)){for(const s of _workerPool.workers)if(s.busy)return;_workerPool.queue.length>0||(_workerPool.terminate(),_workerPool=null)}}function canUseOffscreenPipeline(){return BrowserSupport.canTry("offscreen")}async function probeOffscreenPipeline(){if(!BrowserSupport.canTry("offscreen"))return!1;try{const a=new OffscreenCanvas(2,2),e=a.getContext("2d",{willReadFrequently:!0,premultipliedAlpha:!1});if(!e)return!1;e.fillStyle="#000",e.fillRect(0,0,2,2);const r=await a.convertToBlob({type:"image/png"}),s=await BrowserSupport.probeWorker(PIXEL_WORKER_CODE,{mode:"image",blob:r,width:2,height:2,curve:hilbert2DPacked(2,2),offset:0,encrypt:!1,key:"2x2"});return!!(s&&s.blob instanceof Blob&&s.blob.size>0)}catch{return!1}}BrowserSupport.registerProbe("offscreen",probeOffscreenPipeline);async function restoreImageData(a){const e=await storage.get(`original_${a.id}`);if(!e)throw new Error(t("error.originalMissing"));await storage.delete(`current_${a.id}`),a.scrambleLevel=0,a.format=(e.type||"image/png").replace("image/","").toUpperCase(),a.size=e.size,await updateThumbnail(a.id,e),updateImageInfo(a.id)}async function commitProcessedResult(a,e,r,s,i){await storage.set(`current_${a.id}`,r),a.scrambleLevel=(a.scrambleLevel||0)+(s==="encrypt"?1:-1),a.format="PNG",a.size=r.size;let n=!1;if(i&&i.blob&&typeof applyPrecomputedThumbnail=="function")try{n=await applyPrecomputedThumbnail(a.id,i.blob,i)}catch{n=!1}n||await updateThumbnail(a.id,r,e),updateImageInfo(a.id)}async function tryProcessImageOffscreen(a,e,r){if(e==="restore"||!r||r.failed||!canUseOffscreenPipeline())return!1;let s;try{s=await storage.getCurrent(a.id)}catch{return!1}if(!s)return!1;const i=a.width,n=a.height;let o=null;if(typeof currentViewMode<"u"&&currentViewMode!=="list"&&typeof getThumbnailTarget=="function"&&typeof getThumbnailEncodeParams=="function")try{const c=getThumbnailTarget(a.id);if(c&&c.maxWidth>0&&c.maxHeight>0){const[u,g]=await getThumbnailEncodeParams();o={maxWidth:c.maxWidth,maxHeight:c.maxHeight,mime:u,quality:g,layoutKey:c.metrics.key}}}catch{o=null}let l;try{const{curve:c,offset:u}=await getCachedCurveAsync(i,n);l=await r.processImage({blob:s,width:i,height:n,curve:c,offset:u,key:i+"x"+n,encrypt:e==="encrypt",thumb:o})}catch(c){return(!c||c.code!=="SIZE_MISMATCH")&&BrowserSupport.disable("offscreen"),!1}const m=l&&l.blob;if(!(m instanceof Blob))return BrowserSupport.disable("offscreen"),!1;BrowserSupport.markAvailable("offscreen");const f=o&&l.thumbBlob instanceof Blob?{blob:l.thumbBlob,layoutKey:o.layoutKey,maxWidth:o.maxWidth,maxHeight:o.maxHeight}:null;return await commitProcessedResult(a,null,m,e,f),!0}async function prepareImageForPixelOperation(a){const e=await storage.getCurrent(a.id);if(!e)throw new Error(t("error.dataMissing"));const r=await createImageBitmap(e,{premultiplyAlpha:"none"});let s=null,i=!1;try{s=getCanvasFromPool(r.width,r.height);const n=drawBitmapToCanvas(s,r,{willReadFrequently:!0}),o=n.getImageData(0,0,s.width,s.height);return i=!0,{bitmap:r,canvas:s,ctx:n,imgData:o}}finally{i||(s&&releaseCanvasToPool(s),r.close())}}async function processSingleImage(a,e){if(e==="restore"){await restoreImageData(a);return}if(canUseOffscreenPipeline()){const f=getWorkerPool();if(!f.failed&&await tryProcessImageOffscreen(a,e,f))return}const r=a.width,s=a.height,i=getCachedCurveAsync(r,s);i.catch(()=>{});const{bitmap:n,canvas:o,ctx:l,imgData:m}=await prepareImageForPixelOperation(a);try{const f=o.width*o.height,c=o.width===r&&o.height===s?await i:await getCachedCurveAsync(o.width,o.height),u=unpackCurve(c.curve),g=new Uint32Array(m.data.buffer,m.data.byteOffset,f),b=new ImageData(o.width,o.height),w=new Uint32Array(b.data.buffer);permutePixelsByCurve(g,w,u,c.offset,e==="encrypt"),l.putImageData(b,0,0);const h=await canvasToBlobPromise(o,"image/png");await commitProcessedResult(a,o,h,e)}finally{n&&n.close(),releaseCanvasToPool(o)}}let serialFallbackTail=Promise.resolve();function processSingleImageSerialized(a,e){const r=serialFallbackTail.then(()=>processSingleImage(a,e));return serialFallbackTail=r.catch(()=>{}),r}async function processOneImageConcurrent(a,e,r){if(e==="restore"){await restoreImageData(a);return}if(await tryProcessImageOffscreen(a,e,r))return;if(r.failed){await processSingleImageSerialized(a,e);return}const s=a.width,i=a.height,n=getCachedCurveAsync(s,i);n.catch(()=>{});const{bitmap:o,canvas:l,ctx:m,imgData:f}=await prepareImageForPixelOperation(a);try{const c=l.width*l.height,u=f.data.buffer,g=f.data.byteOffset===0&&f.data.byteLength===u.byteLength?u:u.slice(f.data.byteOffset,f.data.byteOffset+f.data.byteLength),{curve:b,offset:w}=l.width===s&&l.height===i?await n:await getCachedCurveAsync(l.width,l.height),h=await r.process({srcBuffer:g,curve:b,offset:w,key:l.width+"x"+l.height,encrypt:e==="encrypt",totalPixels:c}),d=new ImageData(new Uint8ClampedArray(h),l.width,l.height);m.putImageData(d,0,0);const p=await canvasToBlobPromise(l,"image/png");r.recycle(h),await commitProcessedResult(a,l,p,e)}finally{o&&o.close(),releaseCanvasToPool(l)}}async function processBatchConcurrent(a){const e=guardEmptySelection();if(!e)return null;const r=new Set(e),s=new Map(images.map(h=>[h.id,h])),i=[],n=new Set;for(let h=0;h<processOrder.length;h++){const d=processOrder[h];if(d<0||d>=images.length)continue;const p=images[d];!p||!r.has(p.id)||n.has(p.id)||(n.add(p.id),i.push(p))}for(const h of e){if(n.has(h))continue;const d=s.get(h);d&&(i.push(d),n.add(h))}if(i.length===0)return showTempStatus(t("toast.selectFirst")),null;batchStatusEl.innerHTML='<div class="loading"></div> '+t("progress.processing",{n:i.length}),startProcessingTimer(i.length,a),refreshWorkerPoolForThreadCount();const o=getWorkerPool(),l=o.failed;l&&getWorkerThreadCount()>0&&!workerFallbackWarned&&(workerFallbackWarned=!0,logWarn(t("log.worker.label"),t("log.worker.unavailableSerial"))),l||i.sort((h,d)=>d.width*d.height-h.width*h.height);const m=Math.max(1,o.size*2),f=l?null:new Semaphore(m);let c=0,u=0,g=0;const b=createProgressThrottleState(),w=async function(h){const d=getImageItemEl(h.id),p=d?showProcessingOverlay(d):null;let v=0;try{if(f){const y=getBatchTaskWeight(h,m);await f.acquire(y),v=y}l?await processSingleImage(h,a):await processOneImageConcurrent(h,a,o),c++}catch(y){u++,logError(h.name,t("log.common.processFailed",{msg:y.message||t("error.unknown")}))}finally{p&&p.remove(),g++;try{await updateProgressStatusThrottled(batchStatusEl,g,i.length,"action.process",b)}finally{v>0&&f.release(v)}}};if(l)for(const h of i)await w(h);else await Promise.allSettled(i.map(w));return showBatchStatus(c,u,"action.process"),!0}
