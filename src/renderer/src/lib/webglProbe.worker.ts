// The page's GPU questions, asked off the page's main thread (webglSupport.ts, BUILDFLAKE and OPENHANG): a context
// made on an OffscreenCanvas here waits on a busy or stuck GPU process without freezing the page. Posts the terminals'
// answer (the WebGL2 renderer's name, '' when the host hides it, null when there is no WebGL2 context) and the World's
// (whether any WebGL context could be made), from the same context.
import { probeWebgl } from './webglSupport'

postMessage(probeWebgl((kind) => new OffscreenCanvas(1, 1).getContext(kind) as WebGLRenderingContext | null))
