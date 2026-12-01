'use strict'
// FLAKES R12 item 4, ruling 2a: a known-count fixture. hit() runs a known number of times; its n < 0 arm never runs.
function hit(n) {
  if (n < 0) {
    return 'never'
  }
  return n * 2
}
function unused() {
  return 'never called'
}
module.exports = { hit, unused }
