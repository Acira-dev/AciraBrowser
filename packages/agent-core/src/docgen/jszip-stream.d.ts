// SPDX-License-Identifier: AGPL-3.0-only
// jszip's streaming interface (JSZipObject.internalStream, documented in its "stream" section) is missing from its type declarations.
import 'jszip'

declare module 'jszip' {
  interface JSZipStream {
    on(event: 'data', handler: (chunk: Uint8Array) => void): JSZipStream
    on(event: 'error', handler: (error: Error) => void): JSZipStream
    on(event: 'end', handler: () => void): JSZipStream
    pause(): JSZipStream
    resume(): JSZipStream
  }
  interface JSZipObject {
    internalStream(type: 'uint8array'): JSZipStream
  }
}
