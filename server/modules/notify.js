// Vertex Core — notification module.
// Wraps email (Resend), WhatsApp (Meta Cloud API), ntfy inbox.

const notify = require("../notify");

module.exports = {
  notify: notify.notify || notify,
  ...notify
};