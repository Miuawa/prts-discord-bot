// Runs before every test file (bunfig.toml). The roleplay module, which needed a
// throwaway kit folder here, was removed (git tag roleplay-module-v1).
import { join } from 'path'
import { tmpdir } from 'os'

// Never read the real cache/models.json (PRTS Control's Model settings) in tests.
process.env.PRTS_MODELS_FILE ??= join(tmpdir(), `prts-test-no-models-${process.pid}.json`)
export {}
