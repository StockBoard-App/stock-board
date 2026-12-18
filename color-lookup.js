/**
 * Exterior paint color lookup & WCAG contrast helper for Live Inventory.
 */
window.CoreColorLookup = (function () {
  var PAINT_CATALOG = [
    { key: 'deep ocean blue', hex: '#1A355E' },
    { key: 'deep blue pearl', hex: '#1A355E' },
    { key: 'champagne silver', hex: '#CCC4B4' },
    { key: 'brilliant silver', hex: '#C6CCD3' },
    { key: 'energetic ember', hex: '#B2341F' },
    { key: 'obsidian green', hex: '#2B3E33' },
    { key: 'tactical green', hex: '#384A3B' },
    { key: 'monarch orange', hex: '#B84414' },
    { key: 'magnetic black', hex: '#1B1E22' },
    { key: 'scarlet ember', hex: '#9E1B24' },
    { key: 'everest white', hex: '#F2F4F2' },
    { key: 'glacier white', hex: '#F7F8FA' },
    { key: 'atlantic gray', hex: '#636C75' },
    { key: 'electric blue', hex: '#1B56A8' },
    { key: 'caspian blue', hex: '#24497A' },
    { key: 'canyon bronze', hex: '#73533C' },
    { key: 'fresh powder', hex: '#F6F7F8' },
    { key: 'gun metallic', hex: '#50565E' },
    { key: 'boulder gray', hex: '#868E96' },
    { key: 'aspen white', hex: '#F5F5F0' },
    { key: 'pearl white', hex: '#F3F2EC' },
    { key: 'super black', hex: '#17191C' },
    { key: 'cayenne red', hex: '#8C1D24' },
    { key: 'baltic teal', hex: '#255E66' },
    { key: 'coulis red', hex: '#A61C24' },
    { key: 'baja storm', hex: '#A99072' },
    { key: 'bluestone', hex: '#4B6278' },
    { key: 'rosewood', hex: '#5C2A35' }
  ];

  var FALLBACK_COLORS = [
    { key: 'quicksilver', hex: '#C2C8CE' },
    { key: 'champagne', hex: '#CCC4B4' },
    { key: 'burgundy', hex: '#6D1D2B' },
    { key: 'charcoal', hex: '#34393F' },
    { key: 'graphite', hex: '#454A52' },
    { key: 'granite', hex: '#4F545B' },
    { key: 'maroon', hex: '#6A1B24' },
    { key: 'garnet', hex: '#7A1E2C' },
    { key: 'indigo', hex: '#2A3B7A' },
    { key: 'silver', hex: '#C2C8CE' },
    { key: 'bronze', hex: '#73533C' },
    { key: 'orange', hex: '#BF4B16' },
    { key: 'yellow', hex: '#E5C238' },
    { key: 'purple', hex: '#5E3378' },
    { key: 'steel', hex: '#5B646E' },
    { key: 'ebony', hex: '#1E2126' },
    { key: 'black', hex: '#1B1E22' },
    { key: 'beige', hex: '#D9CEB8' },
    { key: 'brown', hex: '#6B472E' },
    { key: 'green', hex: '#246642' },
    { key: 'white', hex: '#F5F6F7' },
    { key: 'navy', hex: '#1A2E54' },
    { key: 'teal', hex: '#1F6A73' },
    { key: 'gold', hex: '#C8A848' },
    { key: 'blue', hex: '#24549E' },
    { key: 'gray', hex: '#666E76' },
    { key: 'grey', hex: '#666E76' },
    { key: 'gun', hex: '#50565E' },
    { key: 'red', hex: '#B02026' },
    { key: 'tan', hex: '#CBB38E' }
  ];

  var FINISH_WORDS_RE = /\b(?:metallic|tricoat|tri-coat|tintcoat|tint-coat|clearcoat|clear-coat|coat|matte|satin|mica|pearlescent|pearl|effect|finish|paint|premium)\b/g;

  function relativeLuminance(hex) {
    var clean = String(hex || '').replace('#', '');
    if (clean.length === 3) {
      clean = clean.charAt(0) + clean.charAt(0) + clean.charAt(1) + clean.charAt(1) + clean.charAt(2) + clean.charAt(2);
    }
    var r = parseInt(clean.slice(0, 2), 16) / 255;
    var g = parseInt(clean.slice(2, 4), 16) / 255;
    var b = parseInt(clean.slice(4, 6), 16) / 255;
    var rl = r <= 0.03928 ? r / 12.92 : Math.pow((r + 0.055) / 1.055, 2.4);
    var gl = g <= 0.03928 ? g / 12.92 : Math.pow((g + 0.055) / 1.055, 2.4);
    var bl = b <= 0.03928 ? b / 12.92 : Math.pow((b + 0.055) / 1.055, 2.4);
    return 0.2126 * rl + 0.7152 * gl + 0.0722 * bl;
  }

  function contrastRatio(hexA, hexB) {
    var l1 = relativeLuminance(hexA);
    var l2 = relativeLuminance(hexB);
    var bright = Math.max(l1, l2);
    var dark = Math.min(l1, l2);
    return (bright + 0.05) / (dark + 0.05);
  }

  function pickTextColor(bgHex) {
    var whiteContrast = contrastRatio(bgHex, '#FFFFFF');
    var darkContrast = contrastRatio(bgHex, '#111820');
    return whiteContrast >= darkContrast ? '#FFFFFF' : '#111820';
  }

  function extractMainColor(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    var parts = s.split(/\s*(?:\/|\bw\/|\bwith\b|\btwo-tone\b|\b2-tone\b)\s*/i);
    for (var i = 0; i < parts.length; i++) {
      var seg = String(parts[i] || '').trim();
      if (seg) return seg;
    }
    return s;
  }

  function normalizeColor(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function stripFinishWords(norm) {
    return String(norm || '')
      .replace(FINISH_WORDS_RE, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function escapeRegex(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function hasWordPhrase(haystack, phrase) {
    if (!haystack || !phrase) return false;
    var re = new RegExp('(?:^|\\s)' + escapeRegex(phrase) + '(?:\\s|$)');
    return re.test(haystack);
  }

  function buildMatchResult(hex, matchedBy, matchKey) {
    var text = pickTextColor(hex);
    var lum = relativeLuminance(hex);
    return {
      hex: hex,
      text: text,
      contrast: contrastRatio(hex, text),
      isLight: lum >= 0.45,
      isDark: lum <= 0.06,
      matchedBy: matchedBy,
      matchKey: matchKey
    };
  }

  function lookupColor(rawColor) {
    var main = extractMainColor(rawColor);
    if (!main) return null;
    var norm = normalizeColor(main);
    if (!norm) return null;
    var stripped = stripFinishWords(norm);

    var i;
    for (i = 0; i < PAINT_CATALOG.length; i++) {
      var np = PAINT_CATALOG[i];
      if (hasWordPhrase(norm, np.key) || hasWordPhrase(stripped, np.key)) {
        return buildMatchResult(np.hex, 'catalog', np.key);
      }
    }

    for (i = 0; i < FALLBACK_COLORS.length; i++) {
      var fb = FALLBACK_COLORS[i];
      if (hasWordPhrase(stripped, fb.key) || hasWordPhrase(norm, fb.key)) {
        return buildMatchResult(fb.hex, 'fallback', fb.key);
      }
    }

    if (hasWordPhrase(norm, 'pearl')) {
      return buildMatchResult('#F1F0EA', 'fallback', 'pearl');
    }

    return null;
  }

  return {
    lookupColor: lookupColor
  };
})();
