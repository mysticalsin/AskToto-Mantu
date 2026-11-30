/** Turn-level diarization error for the ASR bench.
 *  Same cosine join (0.5), unknown floor (0.32) and 8-speaker cap as the live clusterer.
 */

const SEPARATION_THRESHOLD = 0.5
const UNKNOWN_FLOOR = 0.32
const MAX_SPEAKERS = 8
const UNKNOWN_SPEAKER = 'Unknown speaker'

function cosine(left, right) {
  if (left.length !== right.length || left.length === 0) return 0
  let dot = 0
  let leftNorm = 0
  let rightNorm = 0
  for (let i = 0; i < left.length; i += 1) {
    dot += left[i] * right[i]
    leftNorm += left[i] * left[i]
    rightNorm += right[i] * right[i]
  }
  if (leftNorm === 0 || rightNorm === 0) return 0
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm))
}

/** Online labels, "Speaker N", in first-seen order. */
export function clusterLabels(embeddings) {
  const clusters = []
  return embeddings.map((embedding) => {
    let best = -1
    let bestSim = -Infinity
    for (let i = 0; i < clusters.length; i += 1) {
      const sim = cosine(embedding, clusters[i])
      if (sim > bestSim) {
        bestSim = sim
        best = i
      }
    }
    const sim = Number.isFinite(bestSim) ? bestSim : 0
    if (best >= 0 && sim >= SEPARATION_THRESHOLD) return `Speaker ${best + 1}`
    if (clusters.length >= MAX_SPEAKERS && clusters.length > 0) {
      return best >= 0 && sim >= UNKNOWN_FLOOR ? `Speaker ${best + 1}` : UNKNOWN_SPEAKER
    }
    clusters.push(Float32Array.from(embedding))
    return `Speaker ${clusters.length}`
  })
}

/**
 * Fraction of turns whose hypothesis label does not match the reference after the best
 * one-to-one mapping of hypothesis labels onto reference speakers.
 */
export function diarizationErrorRate(reference, hypothesis) {
  if (!Array.isArray(reference) || reference.length === 0 || reference.length !== hypothesis.length) {
    throw new Error('diarization turns must be aligned and non-empty')
  }
  const refs = [...new Set(reference)]
  const hyps = [...new Set(hypothesis)]
  const pairs = hyps.map((hyp) => {
    let ref = refs[0]
    let count = -1
    for (const candidate of refs) {
      let hits = 0
      for (let i = 0; i < reference.length; i += 1) {
        if (hypothesis[i] === hyp && reference[i] === candidate) hits += 1
      }
      if (hits > count) {
        count = hits
        ref = candidate
      }
    }
    return { hyp, ref, count }
  })
  pairs.sort((a, b) => b.count - a.count || String(a.hyp).localeCompare(String(b.hyp)))
  const used = new Set()
  const map = new Map()
  for (const pair of pairs) {
    if (pair.count > 0 && !used.has(pair.ref)) {
      used.add(pair.ref)
      map.set(pair.hyp, pair.ref)
    }
  }
  let errors = 0
  for (let i = 0; i < reference.length; i += 1) {
    if (map.get(hypothesis[i]) !== reference[i]) errors += 1
  }
  return errors / reference.length
}

function voiceSequence(voices) {
  const sequence = []
  for (let round = 0; round < 2; round += 1) {
    for (let i = 0; i < voices.length; i += 1) sequence.push(i)
  }
  return sequence
}

function clipEmbedding(value) {
  return value instanceof Float32Array && value.length > 0
}

/**
 * Separated DER from one embedding per voice, taken from that voice's clip PCM.
 * Without those embeddings the separated error is null and the model is unavailable.
 * collapsedDer stays the all-Them baseline.
 */
export function fixtureDiarization(voices, embeddings) {
  if (!Array.isArray(voices) || voices.length < 2) throw new Error('diarization needs at least two voices')
  const sequence = voiceSequence(voices)
  const reference = sequence.map((index) => voices[index].voice)
  const collapsedDer = diarizationErrorRate(
    reference,
    sequence.map(() => 'Them')
  )
  const names = voices.map((voice) => voice.voice)
  const ready = Array.isArray(embeddings) && embeddings.length === voices.length && embeddings.every(clipEmbedding)
  if (!ready) {
    return { voices: names, separatedDer: null, unavailable: true, collapsedDer, aaSpread: null }
  }
  const sequenced = sequence.map((index) => embeddings[index])
  const separated = clusterLabels(sequenced)
  const again = clusterLabels(sequenced)
  const separatedDer = diarizationErrorRate(reference, separated)
  return {
    voices: names,
    separatedDer,
    unavailable: false,
    collapsedDer,
    aaSpread: Math.abs(separatedDer - diarizationErrorRate(reference, again))
  }
}
