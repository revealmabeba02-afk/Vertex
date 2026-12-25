// Vertex Core — watch module.
// Wraps market watcher (FXSynapse data, alerts, ticks).

const { createWatcher } = require("../watch");

module.exports = {
  createWatcher,
  available: true
};