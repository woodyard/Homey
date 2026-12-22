// ====== CAR STATUS ======
// Copies chosen data about the car from the Homey app "BMW / Mini Connected" to the Logic text
// variable "CarStatus", which the dashboard's car card reads (homey-dashboard/lib/car.js).
//
// Script Name: bmw-data
// Version:     1.0.0
// Date:        2026-12-22
//
// The app keeps everything BMW streams but shows only a little of it. This reads the app's own
// copy: no calls to BMW, and nothing is changed on the car or in the app.
// Only the keys listed below are copied. Position, trips and the chassis number never are.
//
// INSTALLATION: paste into a HomeyScript named "bmw-data". The variable must exist (text).
// FLOW "Car - Status": every 5 minutes, and when the lock, battery or charging changes.

const VERSION = '1.0.0';
const APP_ID = 'com.rexwel.bmwconnected';
const VARIABLE = 'CarStatus';
// A trigger can fire before the app has stored the change that caused it
const SETTLE_MS = 3000;

// Short name in the variable -> BMW's key. The dashboard knows the short names.
const KEYS = {
  tyreFL: 'vehicle.chassis.axle.row1.wheel.left.tire.pressure',
  tyreFR: 'vehicle.chassis.axle.row1.wheel.right.tire.pressure',
  tyreRL: 'vehicle.chassis.axle.row2.wheel.left.tire.pressure',
  tyreRR: 'vehicle.chassis.axle.row2.wheel.right.tire.pressure',
  tyreTargetFL: 'vehicle.chassis.axle.row1.wheel.left.tire.pressureTarget',
  tyreTargetFR: 'vehicle.chassis.axle.row1.wheel.right.tire.pressureTarget',
  tyreTargetRL: 'vehicle.chassis.axle.row2.wheel.left.tire.pressureTarget',
  tyreTargetRR: 'vehicle.chassis.axle.row2.wheel.right.tire.pressureTarget',
  doorDriver: 'vehicle.cabin.door.row1.driver.isOpen',
  doorPassenger: 'vehicle.cabin.door.row1.passenger.isOpen',
  doorRearDriver: 'vehicle.cabin.door.row2.driver.isOpen',
  doorRearPassenger: 'vehicle.cabin.door.row2.passenger.isOpen',
  trunk: 'vehicle.body.trunk.isOpen',
  hood: 'vehicle.body.hood.isOpen',
  windowDriver: 'vehicle.cabin.window.row1.driver.status',
  windowPassenger: 'vehicle.cabin.window.row1.passenger.status',
  windowRearDriver: 'vehicle.cabin.window.row2.driver.status',
  windowRearPassenger: 'vehicle.cabin.window.row2.passenger.status',
  sunroof: 'vehicle.cabin.sunroof.status',
  sunroofTilt: 'vehicle.cabin.sunroof.tiltStatus',
  alarm: 'vehicle.vehicle.antiTheftAlarmSystem.alarm.armStatus',
  chargeStatus: 'vehicle.drivetrain.electricEngine.charging.status',
  chargePower: 'vehicle.powertrain.electric.battery.charging.power',
  chargeMinutes: 'vehicle.drivetrain.electricEngine.charging.timeRemaining',
  chargeMinutesFull: 'vehicle.drivetrain.electricEngine.charging.timeToFullyCharged',
  chargeTarget: 'vehicle.powertrain.electric.battery.stateOfCharge.target',
  plug: 'vehicle.body.chargingPort.status',
  plugged: 'vehicle.powertrain.tractionBattery.charging.port.anyPosition.isPlugged',
  batteryMaxKwh: 'vehicle.drivetrain.batteryManagement.maxEnergy',
  batteryPrecondition: 'vehicle.powertrain.electric.battery.preconditioning.state',
  serviceKm: 'vehicle.status.serviceDistance.next',
};

await wait(SETTLE_MS);

const app = await Homey.apps.getApp({ id: APP_ID });
const devices = await app.get({ path: '/getRegisteredDevices' });
const cache = devices && devices[0] && devices[0].storeData && devices[0].storeData.telematicCache;
if (!cache) throw new Error('The BMW app has no data about a car');

// Each value with the time the car reported it: { tyreFL: [290, 1797955000000], ... }
const data = {};
for (const [name, key] of Object.entries(KEYS)) {
  const point = cache[key];
  if (!point || point.value === null || point.value === undefined) continue;
  data[name] = [point.value, Date.parse(point.timestamp) || null];
}
if (!Object.keys(data).length) throw new Error('None of the wanted data is in the BMW app');

const variables = Object.values(await Homey.logic.getVariables());
const variable = variables.find((v) => v.name === VARIABLE);
// Not created here: two runs at once would make two of them
if (!variable) throw new Error(`Logic text variable ${VARIABLE} not found`);

const value = JSON.stringify({ v: VERSION, schema: 1, publishedAt: Date.now(), cars: devices.length, data });
await Homey.logic.updateVariable({ id: variable.id, variable: { value } });
log(`CarStatus ${VERSION}: ${Object.keys(data).length} of ${Object.keys(KEYS).length} values, ${value.length} characters`);
return true;
// END CarStatus 1.0.0
