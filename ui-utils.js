"use strict";

(() => {
  const formatDistance = metres => metres >= 1000 ? `${(metres / 1000).toFixed(1)} km` : `${Math.round(metres)} m`;
  const formatCoordinates = point => `${Number(point.lat).toFixed(5)}, ${Number(point.lon).toFixed(5)}`;
  const ui = { formatDistance, formatCoordinates };
  if (typeof module !== "undefined" && module.exports) module.exports = ui;
  else window.SafeStrideUI = ui;
})();
