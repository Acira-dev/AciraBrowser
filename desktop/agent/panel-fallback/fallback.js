// SPDX-License-Identifier: AGPL-3.0-only
// Shown only when the React panel build (desktop/agent/panel/index.html) is missing. Proves docking and the IPC round trip; nothing else.
(function () {
  'use strict'
  var api = window.aciraAgent
  var status = document.getElementById('status')
  var log = document.getElementById('log')
  var form = document.getElementById('form')
  var input = document.getElementById('text')
  var send = document.getElementById('send')

  function row(label, text) {
    var el = document.createElement('div')
    el.className = 'row'
    var b = document.createElement('b')
    b.textContent = label + ' '
    el.appendChild(b)
    el.appendChild(document.createTextNode(text))
    log.appendChild(el)
    log.scrollTop = log.scrollHeight
    return el
  }

  if (!api) {
    status.textContent = 'Your AI could not start. Close Acira and open it again.'
    send.disabled = true
    return
  }

  api.invoke('panel.ready').then(function (info) {
    status.textContent = 'Your AI could not open its full window. Close Acira and open it again; if this stays, install Acira again.'
  }, function (error) {
    status.textContent = 'Your AI is not answering. Close Acira and open it again.'
  })

  var current = null
  api.on('chunk', function (envelope) {
    var part = envelope && envelope.chunk
    if (!part || part.type !== 'text-delta') return
    if (!current) current = row('Your AI', '')
    current.appendChild(document.createTextNode(part.delta))
  })
  api.on('event', function (event) {
    if (event && event.type === 'run.state' && (event.state === 'done' || event.state === 'error' || event.state === 'stopped')) current = null
  })

  form.addEventListener('submit', function (e) {
    e.preventDefault()
    var text = input.value.trim()
    if (!text) return
    input.value = ''
    row('You', text)
    current = null
    api.invoke('send', { text: text }).catch(function (error) { row('Error', error.message) })
  })
})()
