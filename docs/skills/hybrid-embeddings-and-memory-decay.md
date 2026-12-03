# Skill: Hybrid Semantic Embeddings & Temporal Memory Decay

> Collected from NVIDIA NIM NeMo Retriever (`/v1/embeddings`), Ollama (`/api/embed`), and agent memory architectures (`Mem0`, `Zep/Graphiti`, `Letta`).

## 1. Hybrid Similarity (Semantic + Lexical)
Pure word/bigram overlap misses paraphrases with disjoint vocabulary (e.g., *"keep functions pure"* vs. *"avoid mutating shared state in helpers"*).

### Endpoint Contracts
1. **NVIDIA NIM / OpenAI-Compatible (`/v1/embeddings`)**:
   - `POST ${baseUrl}/embeddings`
   - Body: `{ "model": "nvidia/nv-embedqa-e5-v5", "input": "..." }` (plus `Authorization: Bearer ${NVIDIA_API_KEY}`)
   - Response: `{ data: [{ embedding: number[] }] }`
2. **Ollama Native (`/api/embed`)**:
   - `POST http://localhost:11434/api/embed` (stripping `/v1` suffix when calling native endpoint, or using `/v1/embeddings`)
   - Body: `{ "model": "nomic-embed-text", "input": ["..."] }`
   - Response: `{ embeddings: number[][] }` (already L2-normalized)
3. **Zero-Network Deterministic Semantic Hashing Fallback (`computeCharNgramVector`)**:
   - Always available offline and inside Cloudflare Workers with zero latency.
   - Builds a normalized 128-dimension signed random-projection / FNV-1a hashed character 3-gram + stem vector (with synonym stem normalization: e.g. `pure <-> immutable/side-effect`, `concise <-> brief/terse`, `prepared <-> parameterized`).
   - Combined score: `hybridSim = 0.55 * cosineSimilarity(vecA, vecB) + 0.45 * sorensenDice(a, b)` when remote/local neural embeddings aren't cached, or `0.70 * neuralCosine + 0.30 * lexical` when `embedding_json` vectors exist!

## 2. Temporal Forgetting Curve & Confidence Decay (`Mem0` / `Zep` Pattern)
Instead of hard-deleting old preferences via naive TTL:
- Track `last_reinforced_at` (or `updated_at`) and `evidence_count` on every learning.
- Compute **effective confidence** using bounded Ebbinghaus-style exponential decay:
  $$\text{halfLifeDays} = 45 + 15 \cdot \min(\text{evidenceCount}, 8)$$
  $$\text{decayFactor} = \exp\left(-\frac{\ln(2) \cdot \text{daysSinceLastTouch}}{\text{halfLifeDays}}\right)$$
  $$\text{effectiveConfidence} = \max(\text{floor}, \text{confidence} \cdot (0.72 + 0.28 \cdot \text{decayFactor}))$$
- **Properties**:
  - Newly confirmed or high-evidence rules retain almost full confidence for months.
  - Unreinforced stale hints (> 90 days untouched) naturally sink below active high-signal rules in `taste_get_context` ranking and can be surfaced for sweep/archival without abrupt data loss.

## 3. Custom Domain Conflict Axes Persistence
- Store `conflict_axes_json` (`Array<{ axis: string; sideA: string; sideB: string }>` or `[sideA, sideB]`) directly on `domain_packs` in SQLite and D1.
- During Step 2 `classifyWithTaste1`, merge global `CONFLICT_AXES` with custom axes from `domainPacks` (converting terms cleanly into safe word-boundary regexes or phrase matchers) so any language (`rust`: `unwrap()` vs `?`) or daily workflow (`writing`: `UK spelling` vs `US spelling`) enforces contradiction protection automatically.
