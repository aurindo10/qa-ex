if (typeof self.URL === 'undefined' || typeof self.URL.createObjectURL !== 'function') {
  self.URL = {
    createObjectURL(blob) {
      return Promise.resolve(new Response(blob).text()).then((text) => 'data:text/plain;base64,' + btoa(text));
    },
    revokeObjectURL() {}
  };
}
