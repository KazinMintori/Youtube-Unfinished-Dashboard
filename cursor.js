// A classic script, because it runs both in the extension's modules and in YouTube's
// own page, where modules of an extension cannot be loaded.
globalThis.unfinishedCursor = (() => {
  // ---------------------------------------------------------------------------
  // Continuation tokens
  //
  // A History continuation token is a small protobuf message. Its only payload is
  // the timestamp of the last entry already served, so a token can be written for
  // any moment. That is what allows several parts of the history to be read at once.
  // ---------------------------------------------------------------------------

  const ROOT = 80226972;
  const CURSOR = 337496937;

  const toBase64Url = (bytes) => btoa(bytes).replace(/\+/g, "-").replace(/\//g, "_");
  const fromBase64Url = (text) => atob(decodeURIComponent(text).replace(/-/g, "+").replace(/_/g, "/"));

  function varint(value) {
    let bytes = "";
    for (; value > 127; value = Math.floor(value / 128)) bytes += String.fromCharCode((value % 128) | 128);
    return bytes + String.fromCharCode(value);
  }
  const numberField = (field, value) => varint(field * 8) + varint(value);
  const bytesField = (field, bytes) => varint(field * 8 + 2) + varint(bytes.length) + bytes;

  function readFields(bytes) {
    const fields = {};
    let offset = 0;
    const next = () => {
      let value = 0;
      let scale = 1;
      let byte;
      do {
        if (offset >= bytes.length) throw new Error("truncated");
        byte = bytes.charCodeAt(offset++);
        value += (byte & 127) * scale;
        scale *= 128;
      } while (byte & 128);
      return value;
    };
    while (offset < bytes.length) {
      const tag = next();
      if (tag % 8 === 0) fields[Math.floor(tag / 8)] = next();
      else if (tag % 8 === 2) {
        const length = next();
        fields[Math.floor(tag / 8)] = bytes.slice(offset, offset + length);
        offset += length;
      } else throw new Error("unknownWireType");
    }
    return fields;
  }

  function writeCursor({ seconds, nanos = 0, sections = 1 }) {
    const cursor = bytesField(CURSOR, bytesField(1, numberField(1, seconds) + numberField(2, nanos)));
    const params = numberField(1, sections) + bytesField(15, toBase64Url(cursor).replace(/=+$/, ""));
    return encodeURIComponent(toBase64Url(bytesField(ROOT,
      bytesField(2, "FEhistory") + bytesField(3, encodeURIComponent(toBase64Url(params))) +
      bytesField(35, "browse-feedFEhistory"))));
  }

  // Returns null unless rebuilding the token reproduces it exactly. If YouTube
  // ever changes the format, the reader falls back to following its own tokens.
  function readCursor(token) {
    try {
      const params = readFields(fromBase64Url(readFields(readFields(fromBase64Url(token))[ROOT])[3]));
      const time = readFields(readFields(readFields(fromBase64Url(params[15]))[CURSOR])[1]);
      const cursor = { seconds: time[1], nanos: time[2] || 0, sections: params[1] };
      return writeCursor(cursor) === token ? cursor : null;
    } catch {
      return null;
    }
  }

  return { read: readCursor, write: writeCursor };
})();
