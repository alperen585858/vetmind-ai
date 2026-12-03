declare module 'dicom-parser' {
  export interface Fragment {
    offset: number
    position: number
    length: number
  }

  export interface Element {
    tag?: string
    dataOffset: number
    length: number
    /** Present on encapsulated (compressed) PixelData. */
    fragments?: Fragment[]
    basicOffsetTable?: number[]
  }

  export interface DataSet {
    string: (tag: string) => string | undefined
    uint16: (tag: string) => number | undefined
    uint32: (tag: string) => number | undefined
    floatString: (tag: string) => number | undefined
    intString: (tag: string) => number | undefined
    elements: Record<string, Element>
    byteArray: Uint8Array
  }

  export function parseDicom(byteArray: Uint8Array, options?: object): DataSet

  /** Bytes of one compressed frame (needs a basic offset table when there are several frames). */
  export function readEncapsulatedImageFrame(
    dataSet: DataSet,
    pixelDataElement: Element,
    frameIndex: number,
  ): Uint8Array

  /** Concatenated bytes of the given fragments (single-frame without offset table). */
  export function readEncapsulatedPixelDataFromFragments(
    dataSet: DataSet,
    pixelDataElement: Element,
    startFragmentIndex: number,
    numFragments?: number,
  ): Uint8Array
}

declare module 'jpeg-lossless-decoder-js' {
  export class Decoder {
    /** Decoded samples, rows * cols * bytesPerComponent * components. */
    decompress(buffer: ArrayBuffer, offset?: number, length?: number): ArrayBuffer
  }
}
