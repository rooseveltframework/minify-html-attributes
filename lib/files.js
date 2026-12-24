const fs = require('node:fs')
const path = require('node:path')

// ignoreBOM keeps a leading byte order mark in the text
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

const isHidden = name => name.startsWith('.')

// lists every file under `directory` that is not hidden, following symbolic links unless they lead back to a directory already listed
function listFiles (directory) {
  if (!directory) return []
  const files = []
  const visited = new Set()

  function walk (current) {
    let realPath
    let entries
    try {
      realPath = fs.realpathSync(current)
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return // a missing directory has no files
    }
    if (visited.has(realPath)) return
    visited.add(realPath)

    for (const entry of entries) {
      if (isHidden(entry.name)) continue
      const entryPath = path.join(current, entry.name)
      let isFile = entry.isFile()
      let isDirectory = entry.isDirectory()
      if (entry.isSymbolicLink()) {
        const target = fs.statSync(entryPath, { throwIfNoEntry: false }) // null when the link is broken
        isFile = !!target?.isFile()
        isDirectory = !!target?.isDirectory()
      }
      if (isFile) files.push(entryPath)
      else if (isDirectory) walk(entryPath)
    }
  }

  walk(directory)
  return files.sort() // keeps output deterministic
}

// reads a file as utf-8 text, or returns null and calls `onSkip` with the reason: 'unreadable', 'too large', 'binary', or 'not utf-8'
function readTextFile (filePath, { maxBytes = 16 * 1024 * 1024, onSkip = () => {} } = {}) {
  let buffer
  try {
    const stats = fs.statSync(filePath)
    if (stats.size > maxBytes) {
      onSkip('too large')
      return null
    }
    buffer = fs.readFileSync(filePath)
  } catch {
    onSkip('unreadable')
    return null
  }
  if (buffer.includes(0)) {
    onSkip('binary')
    return null
  }
  try {
    return decoder.decode(buffer)
  } catch {
    onSkip('not utf-8')
    return null
  }
}

// whether a file name ends in one of the extensions, which can have several parts, such as `.blade.php`
function hasExtension (filePath, extensions) {
  const name = path.basename(filePath).toLowerCase()
  return extensions.some(extension => name.endsWith(extension))
}

module.exports = { listFiles, readTextFile, hasExtension }
