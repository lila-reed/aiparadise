const CLOCK_REFRESH_MS = 1000;
const FULL_BATTERY_PERCENT = 100;
const HIGH_BATTERY_PERCENT = 75;
const MEDIUM_BATTERY_PERCENT = 35;
const BATTERY_ICONS = new URL("../../../image/common/battery_status.svg", import.meta.url);

/** 充电中优先显示闪电图标，其余状态按剩余百分比划分。 */
function batteryIcon(percent, charging) {
  if (charging) return "charging";
  if (percent === FULL_BATTERY_PERCENT) return "full";
  if (percent >= HIGH_BATTERY_PERCENT) return "high";
  if (percent >= MEDIUM_BATTERY_PERCENT) return "medium";
  return percent > 0 ? "low" : "empty";
}

/**
 * 监听设备电量与浏览器网络状态。返回一个函数，控制何时刷新本地时钟。
 * @param {string} prefix 各状态控件 ID 的游戏前缀。
 */
export function initializeGameDeviceStatus(prefix) {
  const batteryStatus = document.getElementById(`${prefix}-battery-status`);
  const batteryValue = document.getElementById(`${prefix}-battery-value`);
  const batteryGraphic = batteryStatus.querySelector("svg");
  const batterySymbol = batteryGraphic.querySelector("use");
  const clock = document.getElementById(`${prefix}-local-time`);
  const networkStatus = document.getElementById(`${prefix}-network-status`);
  const clockFormat = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  let timer;

  /** 按浏览器报告的在线状态更新标签。 */
  function updateNetwork() {
    const online = navigator.onLine;
    networkStatus.textContent = online ? "在线" : "离线";
    networkStatus.toggleAttribute("data-offline", !online);
  }

  /** 以设备时区显示当前时间。 */
  function updateClock() {
    const time = clockFormat.format(new Date());
    if (clock.dateTime === time) return;
    clock.dateTime = time;
    clock.textContent = time;
  }

  /** 电量接口被拒绝或不可用时提供明确状态。 */
  async function watchBattery() {
    try {
      const battery = await navigator.getBattery?.();
      if (battery) {
        /** 同步当前电量和充电状态。 */
        function updateBattery() {
          const percent = Math.round(battery.level * FULL_BATTERY_PERCENT);
          const charging = battery.charging && battery.level < 1;
          const label = charging ? "充电中" : battery.charging ? "已充满" : "未充电";
          batterySymbol.setAttribute("href", `${BATTERY_ICONS.href}#${batteryIcon(percent, charging)}`);
          batteryGraphic.removeAttribute("hidden");
          batteryValue.textContent = `${percent}%`;
          batteryStatus.setAttribute("aria-label", `电量 ${percent}%，${label}`);
          batteryStatus.title = batteryStatus.getAttribute("aria-label");
        }
        battery.addEventListener("levelchange", updateBattery);
        battery.addEventListener("chargingchange", updateBattery);
        updateBattery();
        return;
      }
    } catch {
      // 浏览器可能限制页面读取电量。
    }
    batteryValue.textContent = "电量不可用";
    batteryStatus.setAttribute("aria-label", batteryValue.textContent);
  }

  window.addEventListener("online", updateNetwork);
  window.addEventListener("offline", updateNetwork);
  updateNetwork();
  void watchBattery();
  return (visible) => {
    clearInterval(timer);
    if (visible) {
      updateClock();
      timer = setInterval(updateClock, CLOCK_REFRESH_MS);
    }
  };
}
