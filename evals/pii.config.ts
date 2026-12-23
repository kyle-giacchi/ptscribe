import config from './playwright.config';

type Dtype = 'q8' | 'q4';

// To try a model, add a line: any token-classification repo with an `onnx/` folder works.
// `mb` is the download size at that dtype, for the comparison table.
const model = (name: string, repo: string | null, dtype: Dtype, mb: number) => ({
  name,
  testMatch: 'pii.spec.ts',
  metadata: { model: repo, dtype, mb },
});

export default {
  ...config,
  // Not listed: openai/privacy-filter. Its q4, q4f16 and q8 files all need an operation
  // (GatherBlockQuantized) that the WASM runtime lacks, so it cannot load.
  projects: [
    model('patterns', null, 'q8', 0),
    model('bert-ner', 'Xenova/bert-base-NER', 'q8', 109),
    model('bert-small-pii', 'onnx-community/bert-small-pii-detection-ONNX', 'q8', 29),
    model('stanford-deid', 'onnx-community/stanford-deidentifier-base-ONNX', 'q8', 110), // the app's default
    model('i2b2-deid', 'onnx-community/deid_bert_i2b2-ONNX', 'q8', 109),
    model('nym', 'onnx-community/nym-pii-multilingual-ONNX', 'q4', 196),
    model('openmed', 'onnx-community/OpenMed-PII-SuperClinical-Base-184M-v1-ONNX', 'q4', 506),
  ],
};
