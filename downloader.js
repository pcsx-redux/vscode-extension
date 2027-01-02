const fs = require('fs-extra')
const Axios = require('axios').Axios
const { once } = require('node:events')
const { pipeline } = require('node:stream/promises')
const path = require('path')
const unzipper = require('unzipper')
const progressNotification = require('./progressnotification.js')

// A bare Axios takes the page that comes with a 404 for the file.
const axios = new Axios({
  validateStatus: (status) => status >= 200 && status < 300
})

let downloads = 0

const unpack = async (archive, output) => {
  const source = fs.createReadStream(archive)
  const extract = unzipper.Extract({ path: output })
  source.on('error', (err) => extract.emit('error', err))
  try {
    await source.pipe(extract).promise()
  } finally {
    // Windows doesn't delete a file that is still open.
    source.destroy()
    if (!source.closed) await once(source, 'close')
  }
}

// Saves url as the file output, or unpacks it into the directory output. Nothing
// is there under its own name before all of it has arrived: that name is how the
// tools are found to be installed.
exports.downloadFile = async (url, output, unzip) => {
  const { progressReporter, progressResolver } =
    await progressNotification.notify('Download in progress', 'Downloading...')
  const partial = `${output}.${process.pid}-${downloads++}.part`
  let reported = 0
  try {
    await fs.mkdirp(path.dirname(output))
    const response = await axios.request({
      method: 'get',
      url,
      responseType: 'stream',
      onDownloadProgress: ({ loaded, total }) => {
        if (!total) return
        const percent = Math.floor((loaded * 100) / total)
        progressReporter.report({ increment: percent - reported })
        reported = percent
      }
    })
    await pipeline(response.data, fs.createWriteStream(partial))
    if (unzip) {
      progressReporter.report({ message: 'Decompressing...' })
      await unpack(partial, output)
    } else {
      await fs.move(partial, output, { overwrite: true })
    }
  } finally {
    progressResolver()
    await fs.remove(partial)
  }
}
