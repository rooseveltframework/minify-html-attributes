// applies a list of { start, end, text } replacements to a string, dropping any that overlap one before it
function applyEdits (source, edits) {
  if (!edits.length) return source
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end)
  let result = ''
  let cursor = 0
  for (const edit of sorted) {
    if (edit.start < cursor) continue
    result += source.slice(cursor, edit.start) + edit.text
    cursor = edit.end
  }
  return result + source.slice(cursor)
}

module.exports = { applyEdits }
