# Browser OCR dependencies

- [Tesseract.js 7.0.0](https://github.com/naptha/tesseract.js/tree/v7.0.0) provides tesseract.min.js, worker.min.js, and the adjacent bundled third-party notices. Apache-2.0.
- [Tesseract.js-core 7.0.0](https://github.com/naptha/tesseract.js-core) provides the portable non-SIMD, LSTM-only WebAssembly build tesseract-core-lstm.wasm.js. Apache-2.0. The WebAssembly binary is bundled inside this upstream JavaScript artifact.
- The English recognition model is the repository's existing tessdata/eng.traineddata, compressed with gzip for static distribution. See lang/LICENSE and the upstream [tessdata_fast model repository](https://github.com/tesseract-ocr/tessdata_fast). Apache-2.0.

All OCR requests resolve to files under this directory. Foldroom passes page pixels to a local browser worker. Page content is never posted to the website.
