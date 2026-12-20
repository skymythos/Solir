import ELK, { type ElkLayoutArguments, type ElkNode } from "elkjs/lib/elk-api.js";

export default class ElkLayout {
  async layout<T extends ElkNode>(graph: T, options?: ElkLayoutArguments) {
    const workerUrl = new URL("elkjs/lib/elk-worker.min.js", import.meta.url).href;
    const elk = new ELK({ workerUrl });
    try {
      const layoutGraph: ElkNode = JSON.parse(JSON.stringify(graph));
      return await elk.layout(layoutGraph, options);
    } finally {
      elk.terminateWorker();
    }
  }
}
