/**
 * Finds the line number for a given key in config file contents
 */

const LEADING_WS = /^\s*/
const WS_CHAR = /\s/
const STARTS_WS = /^\s/
// Lines this long are matched with the key's regex at lookup instead of being indexed
// (each colon on a line adds the text before it as a candidate key).
const MAX_INDEXED_LINE = 400

/**
 * @typedef {Object} YamlKeyIndex
 * @property {string[]} lines
 * @property {Map<string, number[]>} keys - Key -> ascending indexes of the lines `^(\s*)key\s*:` matches
 * @property {number[]} indents - Leading whitespace length per line
 * @property {number[]} wide - Ascending indexes of lines left out of `keys` (MAX_INDEXED_LINE)
 * @property {Map<string, RegExp>} patterns - Per-key regexes for the `wide` lines
 */

/** @type {WeakMap<object, YamlKeyIndex>} */
const yamlIndexes = new WeakMap()

/**
 * Which lines `^(\s*)KEY\s*:` matches, for every KEY at once. For a non-empty KEY that does not
 * start with whitespace the regex matches exactly when the line, after its leading whitespace,
 * is KEY then optional whitespace then a colon; so the candidates of a line are the texts before
 * each of its colons, with and without the whitespace right before that colon. Built once per
 * `lines` for callers that hold a cache object for them (`owner`), and rebuilt if `lines` changes.
 * @param {string[]} lines
 * @param {object} owner
 * @returns {YamlKeyIndex}
 */
function yamlKeyIndex(lines, owner) {
  const cached = yamlIndexes.get(owner)
  if (cached && cached.lines === lines) return cached
  /** @type {YamlKeyIndex} */
  const index = { lines, keys: new Map(), indents: new Array(lines.length), wide: [], patterns: new Map() }
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]
    const w = LEADING_WS.exec(line)[0].length
    index.indents[li] = w
    if (line.length - w > MAX_INDEXED_LINE) {
      index.wide.push(li)
      continue
    }
    // line[w] is not whitespace, so every candidate is non-empty and starts with it
    for (let c = line.indexOf(':', w + 1); c !== -1; c = line.indexOf(':', c + 1)) {
      let t = c
      while (t > w + 1 && WS_CHAR.test(line[t - 1])) t--
      for (let j = t; j <= c; j++) {
        const key = line.slice(w, j)
        const at = index.keys.get(key)
        if (!at) index.keys.set(key, [li])
        else if (at[at.length - 1] !== li) at.push(li)
      }
    }
  }
  yamlIndexes.set(owner, index)
  return index
}

/**
 * First line index >= `from` that `^(\s*)key\s*:` matches, or -1. Same answer as testing each
 * line from `from` with that regex, for keys the index covers (see usesYamlIndex).
 * @param {YamlKeyIndex} index
 * @param {string} key
 * @param {number} from
 * @returns {number}
 */
function firstYamlKeyLine(index, key, from) {
  let best = -1
  const at = index.keys.get(key)
  if (at) {
    let lo = 0
    let hi = at.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (at[mid] < from) lo = mid + 1
      else hi = mid
    }
    if (lo < at.length) best = at[lo]
  }
  if (index.wide.length) {
    let pattern = index.patterns.get(key)
    if (!pattern) {
      pattern = new RegExp(`^(\\s*)${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`)
      index.patterns.set(key, pattern)
    }
    for (const li of index.wide) {
      if (li < from) continue
      if (best !== -1 && li > best) break
      if (pattern.test(index.lines[li])) {
        best = li
        break
      }
    }
  }
  return best
}

/**
 * Keys the YAML key index answers for: non-empty and not starting with whitespace (the regex
 * could then match with less leading whitespace than the line has).
 * @param {string} key
 * @returns {boolean}
 */
function usesYamlIndex(key) {
  return key !== '' && !STARTS_WS.test(key)
}

/**
 * Find the line number where a key is defined in config file contents
 * @param {string} keyToFind - The key to search for
 * @param {string[]} lines - Array of file lines
 * @param {string} fileType - File extension (e.g., '.yml', '.json', '.toml')
 * @param {object} [linesCache] - A cache object the caller keeps for these unchanged `lines`
 *   (e.g. findLineByPath's prefixCache): YAML lookups then use a per-`lines` key index
 * @returns {number} Line number (1-indexed) or 0 if not found
 */
function findLineForKey(keyToFind, lines, fileType, linesCache) {
  if (!keyToFind || !lines || !lines.length) return 0
  if (linesCache && (fileType === '.yml' || fileType === '.yaml') && typeof keyToFind === 'string' && usesYamlIndex(keyToFind)) {
    return firstYamlKeyLine(yamlKeyIndex(lines, linesCache), keyToFind, 0) + 1
  }

  const escapedKey = keyToFind.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  // One pattern per call (not per line): same match for every line.
  let pattern = null
  // YAML: key: or key :
  if (fileType === '.yml' || fileType === '.yaml') {
    pattern = new RegExp(`^\\s*${escapedKey}\\s*:`)
  // TOML/HCL: key = or key=
  } else if (fileType === '.toml' || fileType === '.hcl') {
    pattern = new RegExp(`^\\s*${escapedKey}\\s*=`)
  // JSON: "key": or "key" :
  } else if (fileType === '.json' || fileType === '.json5') {
    pattern = new RegExp(`"${escapedKey}"\\s*:`)
  // INI: key = or key=
  } else if (fileType === '.ini') {
    pattern = new RegExp(`^\\s*${escapedKey}\\s*=`)
  // dotenv: KEY= or export KEY=
  } else if (fileType === '.env') {
    pattern = new RegExp(`^\\s*(?:export\\s+)?${escapedKey}\\s*=`)
  // JS/TS/ESM: key: or "key": or 'key': or `key`: or [`key`]:
  } else if (['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'].includes(fileType)) {
    pattern = new RegExp(`(?:${escapedKey}|"${escapedKey}"|'${escapedKey}'|\`${escapedKey}\`|\\[\`${escapedKey}\`\\])\\s*:`)
  }
  // Default fallback: try YAML-style
  const needle = `${keyToFind}:`
  const lineIdx = pattern
    ? lines.findIndex((line) => pattern.test(line))
    : lines.findIndex((line) => line.includes(needle))

  return lineIdx !== -1 ? lineIdx + 1 : 0
}

/**
 * Walk a dot-separated config path through raw file lines to find the exact line.
 * YAML uses indentation-based nesting, JSON uses brace-based nesting.
 * @param {string} configPath - Dot-separated path (e.g. 'resources.Parameters.Description')
 * @param {string[]} lines - Array of file lines
 * @param {string} fileType - File extension (e.g., '.yml', '.json')
 * @param {Map<string, { li: number, indent: number } | null>} [prefixCache] - YAML walk state
 *   per path prefix, for callers resolving many paths in the same unchanged `lines`
 * @returns {number} Line number (1-indexed) or 0 if not found
 */
function findLineByPath(configPath, lines, fileType, prefixCache) {
  if (!configPath || !lines || !lines.length) return 0

  const isYaml = fileType === '.yml' || fileType === '.yaml'
  const isJson = fileType === '.json' || fileType === '.json5' || fileType === '.jsonc'
  const isEnv = fileType === '.env'
  if (!isYaml && !isJson && !isEnv) return 0

  const segments = configPath.split('.')
  if (isEnv) return findLineByPathEnv(segments, lines)
  if (isYaml) return findLineByPathYaml(segments, lines, prefixCache)
  return findLineByPathJson(segments, lines)
}

/**
 * Find a dotenv key's line. .env is flat, so the key is the first path segment.
 * Handles leading whitespace and an optional `export ` prefix.
 * @param {string[]} segments
 * @param {string[]} lines
 * @returns {number}
 */
function findLineByPathEnv(segments, lines) {
  const key = segments[0]
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`^\\s*(?:export\\s+)?${escaped}\\s*=`)
  for (let li = 0; li < lines.length; li++) {
    if (pattern.test(lines[li])) return li + 1
  }
  return 0
}

/**
 * @param {string[]} segments
 * @param {string[]} lines
 * @param {Map<string, { li: number, indent: number } | null>} [prefixCache] - Walk state per
 *   path prefix for these `lines`: paths sharing a prefix skip re-finding it
 * @returns {number}
 */
function findLineByPathYaml(segments, lines, prefixCache) {
  let searchStart = 0
  let parentIndent = -1
  let prefix = ''

  for (let si = 0; si < segments.length; si++) {
    const key = segments[si]
    // The walk state after a prefix depends only on the prefix (and lines).
    prefix = si === 0 ? key : `${prefix}.${key}`
    let hit
    if (prefixCache && prefixCache.has(prefix)) {
      hit = prefixCache.get(prefix)
    } else {
      hit = prefixCache && usesYamlIndex(key)
        ? findYamlSegmentIndexed(yamlKeyIndex(lines, prefixCache), key, searchStart, parentIndent)
        : findYamlSegment(key, lines, searchStart, parentIndent)
      if (prefixCache) prefixCache.set(prefix, hit)
    }
    if (!hit) return 0

    // Found the key at this nesting level
    if (si === segments.length - 1) {
      return hit.li + 1
    }
    // Descend: next segment must be indented deeper, starting after this line
    parentIndent = hit.indent
    searchStart = hit.li + 1
  }
  return 0
}

/**
 * One step of findLineByPathYaml: the line of `key` under the current parent.
 * @param {string} key
 * @param {string[]} lines
 * @param {number} searchStart
 * @param {number} parentIndent
 * @returns {{ li: number, indent: number } | null}
 */
function findYamlSegment(key, lines, searchStart, parentIndent) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const keyPattern = new RegExp(`^(\\s*)${escaped}\\s*:`)

  for (let li = searchStart; li < lines.length; li++) {
    const match = keyPattern.exec(lines[li])
    if (!match) continue

    const indent = match[1].length
    // Must be exactly one level deeper than parent (or top-level if parentIndent is -1)
    if (parentIndent === -1 && indent === 0) {
      // Top-level key
    } else if (indent <= parentIndent) {
      // We've left the parent's scope — key not found under this parent
      break
    } else if (indent <= parentIndent) {
      continue
    }

    return { li, indent }
  }
  return null
}

/**
 * findYamlSegment answered from the key index: its loop returns or stops at the first line
 * from `searchStart` that the key's regex matches, so only that line's indent decides.
 * @param {YamlKeyIndex} index
 * @param {string} key
 * @param {number} searchStart
 * @param {number} parentIndent
 * @returns {{ li: number, indent: number } | null}
 */
function findYamlSegmentIndexed(index, key, searchStart, parentIndent) {
  const li = firstYamlKeyLine(index, key, searchStart)
  if (li === -1) return null
  const indent = index.indents[li]
  if (parentIndent === -1 && indent === 0) return { li, indent }
  if (indent <= parentIndent) return null
  return { li, indent }
}

/**
 * @param {string[]} segments
 * @param {string[]} lines
 * @returns {number}
 */
function findLineByPathJson(segments, lines) {
  let searchStart = 0
  let targetDepth = 1 // JSON top-level keys are at brace depth 1

  for (let si = 0; si < segments.length; si++) {
    const key = segments[si]
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const keyPattern = new RegExp(`"${escaped}"\\s*:`)
    let depth = 0
    let found = false

    for (let li = searchStart; li < lines.length; li++) {
      const line = lines[li]
      // Track brace depth character by character
      for (let ci = 0; ci < line.length; ci++) {
        const ch = line[ci]
        if (ch === '{') depth++
        else if (ch === '}') depth--
      }

      // Check for key match at the right depth
      // We need to check depth BEFORE the line's closing braces
      let depthBeforeLine = depth
      for (let ci = 0; ci < line.length; ci++) {
        if (line[ci] === '{') depthBeforeLine--
        else if (line[ci] === '}') depthBeforeLine++
      }

      if (keyPattern.test(line)) {
        // Calculate depth at the point where the key appears
        let depthAtKey = 0
        for (let cli = 0; cli < li; cli++) {
          for (let ci = 0; ci < lines[cli].length; ci++) {
            if (lines[cli][ci] === '{') depthAtKey++
            else if (lines[cli][ci] === '}') depthAtKey--
          }
        }
        // Account for any opening braces before the key on this line
        const keyIdx = line.search(keyPattern)
        for (let ci = 0; ci < keyIdx; ci++) {
          if (line[ci] === '{') depthAtKey++
          else if (line[ci] === '}') depthAtKey--
        }

        if (depthAtKey === targetDepth) {
          if (si === segments.length - 1) {
            return li + 1
          }
          targetDepth++
          searchStart = li + 1
          found = true
          break
        }
      }
    }

    if (!found) return 0
  }
  return 0
}

module.exports = {
  findLineForKey,
  findLineByPath
}
