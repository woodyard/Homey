// Numbers as they are written in Danish: "21,4", not "21.4". For text on the screen only, never
// for CSS, SVG paths or what is sent to Homey.
export const dec = (v) => String(v).replace('.', ',');

/** With one decimal always: 21 → "21,0". */
export const dec1 = (v) => dec(Number(v).toFixed(1));
