import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { getQrScanRegion, QR_VIEWFINDER_RATIO } from '../lib/qr-scan-region.ts'

test('QR league scanner requests the front camera through the installed scanner library', async () => {
  const component = await readFile(new URL('../components/riva-qr-scanner.tsx', import.meta.url), 'utf8')
  const preferredCamera = component.match(/preferredCamera:\s*'([^']+)'/)?.[1]
  assert.equal(preferredCamera, 'user')
  const requests = []
  const stream = { getVideoTracks: () => [{ getSettings: () => ({ facingMode: 'user' }) }] }
  const context = vm.createContext({
    navigator: {
      mediaDevices: {
        getUserMedia: async (constraints) => {
          requests.push(constraints)
          return stream
        },
      },
    },
  })

  const source = await readFile(new URL('../node_modules/qr-scanner/qr-scanner.min.js', import.meta.url), 'utf8')
  new vm.Script(source.replace('export default e', 'globalThis.Scanner = e')).runInContext(context)
  const scanner = Object.create(context.Scanner.prototype)
  scanner._preferredCamera = preferredCamera
  const result = await scanner._getCameraStream()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].video.facingMode.exact, 'user')
  assert.equal(requests[0].audio, false)
  assert.equal(result.stream, stream)
  assert.equal(result.facingMode, 'user')
})

test('QR league setup displays players alongside the camera on larger screens', async () => {
  const component = await readFile(new URL('../components/riva-qr-scanner.tsx', import.meta.url), 'utf8')
  assert.match(component, /setupReady \? 'max-w-6xl' : 'max-w-xl'/)
  assert.match(component, /ref=\{scanningLayoutRef\}.*md:grid-cols-2/)
  assert.match(component, /scanningLayoutRef\.current\?\.scrollIntoView\(\{ block: 'start' \}\)/)
  assert.match(component, /order-2 min-w-0 md:order-1/)
  assert.match(component, /order-1 min-w-0 md:order-2/)
  assert.match(component, /aspect-square w-full max-w-\[min\(100%,45vh\)\]/)
  assert.match(component, /object-cover/)
  assert.doesNotMatch(component, /Prihlásenie na tomto zariadení nie je potrebné|No login is needed on this device/)
  assert.match(component, /Spoločný QR kód dvojice/)
})

test('viewfinder is a centered square matching 70% of the visible object-cover camera', () => {
  for (const [width, height] of [[1920, 1080], [1080, 1920], [720, 720], [640, 480], [3840, 2160]]) {
    const region = getQrScanRegion(width, height)
    assert.equal(region.width, region.height)
    assert.equal(region.width, Math.round(Math.min(width, height) * QR_VIEWFINDER_RATIO))
    assert.ok(Math.abs(region.x + region.width / 2 - width / 2) <= 0.5)
    assert.ok(Math.abs(region.y + region.height / 2 - height / 2) <= 0.5)
    assert.ok(region.downScaledWidth <= 1024)
    assert.equal(region.downScaledWidth, region.downScaledHeight)
    for (const viewport of [240, 480, 800]) {
      const scale = viewport / Math.min(width, height)
      const left = (viewport - width * scale) / 2 + region.x * scale
      const top = (viewport - height * scale) / 2 + region.y * scale
      assert.ok(Math.abs(left - viewport * 0.15) <= scale)
      assert.ok(Math.abs(top - viewport * 0.15) <= scale)
      assert.ok(Math.abs(region.width * scale - viewport * 0.7) <= scale)
    }
  }
  assert.equal(getQrScanRegion(0, 0).width, 0)
})

test('installed scanner decodes only the cropped viewfinder and does not retry the whole frame', async () => {
  const draws = []
  class Canvas {
    width = 0
    height = 0
    getContext() {
      return { drawImage: (...args) => draws.push(args) }
    }
  }
  class Video { videoWidth = 1920; videoHeight = 1080 }
  class Detector {
    found = true
    async detect() {
      return this.found ? [{ rawValue: 'riva:player:1', cornerPoints: [{ x: 10, y: 10 }] }] : []
    }
  }
  const context = vm.createContext({
    Image: class {}, HTMLVideoElement: Video, HTMLCanvasElement: Canvas,
    SVGImageElement: class {}, Worker: class {}, BarcodeDetector: Detector,
    window: { setTimeout: (...args) => setTimeout(...args).unref(), clearTimeout },
    document: { createElement: () => new Canvas() }, setTimeout, clearTimeout,
  })
  const source = await readFile(new URL('../node_modules/qr-scanner/qr-scanner.min.js', import.meta.url), 'utf8')
  new vm.Script(source.replace('export default e', 'globalThis.Scanner = e')).runInContext(context)
  const detector = new Detector()
  const video = new Video()
  const region = getQrScanRegion(video.videoWidth, video.videoHeight)
  const result = await context.Scanner.scanImage(video, {
    scanRegion: region, qrEngine: detector, returnDetailedScanResult: true,
  })
  assert.equal(result.data, 'riva:player:1')
  assert.deepEqual(draws[0].slice(1), [region.x, region.y, region.width, region.height, 0, 0, region.downScaledWidth, region.downScaledHeight])
  assert.equal(result.cornerPoints[0].x, region.x + 10)
  detector.found = false
  draws.length = 0
  await assert.rejects(context.Scanner.scanImage(video, {
    scanRegion: region, qrEngine: detector, returnDetailedScanResult: true,
  }), (error) => error === `Scanner error: ${context.Scanner.NO_QR_CODE_FOUND}`)
  assert.equal(draws.length, 1)
  assert.deepEqual(draws[0].slice(1, 5), [region.x, region.y, region.width, region.height])
})
