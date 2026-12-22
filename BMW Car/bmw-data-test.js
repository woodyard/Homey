// BMW data test 1.0 - paste into HomeyScript and run it by hand.
//
// Read-only: asks the "BMW / Mini Connected" app for everything it has received from BMW
// and lists it. Changes nothing in Homey and makes no calls to BMW.
// Left out of the list: position, navigation, the chassis number and other identifiers.

const APP_ID = 'com.rexwel.bmwconnected';
const PRIVATE = /navigation|location|latitude|longitude|altitude|heading|address|destination|\bvin\b|identification|licen[cs]e|\bsim\b|phone/i;

let devices;
try {
  const app = await Homey.apps.getApp({ id: APP_ID });
  log(`App: ${app.name} ${app.version}`);
  devices = await app.get({ path: '/getRegisteredDevices' });
} catch (e) {
  log(`FEJL: kunne ikke laese fra appen: ${e.message || e}`);
  return false;
}
if (!Array.isArray(devices) || !devices.length) {
  log('FEJL: appen svarede, men kender ingen biler');
  return false;
}

const ageText = (iso) => {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (!Number.isFinite(min)) return '?';
  if (min < 60) return `${min} min`;
  return min < 2880 ? `${Math.round(min / 60)} t` : `${Math.round(min / 1440)} d`;
};

devices.forEach((device, i) => {
  const store = device.storeData || {};
  const cache = store.telematicCache || {};
  const vin = String(store.vin || device.deviceId || '');
  const clean = (value) => {
    let text = typeof value === 'string' ? value : JSON.stringify(value);
    if (vin) text = String(text).split(vin).join('<vin>');
    return String(text).slice(0, 60);
  };
  const keys = Object.keys(cache).sort();
  const shown = keys.filter((key) => !PRIVATE.test(key));
  const streamed = keys.filter((key) => cache[key] && cache[key].source === 'mqtt').length;
  log(`Bil ${i + 1}: ${keys.length} data, ${streamed} fra stroemmen, ${keys.length - shown.length} private udeladt`);
  log(`Seneste stroem: ${store.lastMqttUpdate || 'aldrig'}, seneste opslag: ${store.lastApiUpdate || 'aldrig'}`);
  // One message per 40 lines, so nothing is cut off.
  const lines = shown.map((key) => {
    const p = cache[key] || {};
    return `${key.replace(/^vehicle\./, '')} = ${clean(p.value)}${p.unit ? ` ${p.unit}` : ''} (${ageText(p.timestamp)})`;
  });
  for (let n = 0; n < lines.length; n += 40) log(`\n${lines.slice(n, n + 40).join('\n')}`);
});

log('FAERDIG');
return true;
// END bmw-data-test 1.0
