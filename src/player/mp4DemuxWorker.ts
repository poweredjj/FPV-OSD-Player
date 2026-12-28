import {
  demuxMp4File,
  type DemuxWorkerFailure,
  type DemuxWorkerResponse,
  type DemuxWorkerSuccess,
} from './mp4DemuxCore';

export type { DemuxWorkerFailure, DemuxWorkerResponse, DemuxWorkerSuccess };

export interface DemuxWorkerRequest {
  file: File;
}

self.onmessage = async (event: MessageEvent<DemuxWorkerRequest>) => {
  try {
    const { response, transfer } = await demuxMp4File(event.data.file);
    (self as unknown as Worker).postMessage(response, transfer);
  } catch (err) {
    const msg: DemuxWorkerResponse = {
      ok: false,
      reason: err instanceof Error ? err.message : 'MP4 demux failed.',
    };
    (self as unknown as Worker).postMessage(msg);
  }
};
