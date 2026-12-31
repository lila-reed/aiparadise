/**
 * 每局以 new Bot() 单独创建。每 3 个物理帧调用一次，无参数构造，同步返回驾驶操作。
 * @typedef {{id:number, team:number, x:number, y:number, angle:number, alive:boolean,
 *   ammo:number, ammoTicks:number, cooldown:number, shield:boolean, spawnShieldTicks:number,
 *   power:'shield'|'rapid'|'spread'|null, powerTicks:number, kills:number, deaths:number}} Tank
 * @typedef {{x:number,y:number,w:number,h:number}} Wall 矩形掩体，x、y 是左上角。
 * @typedef {{id:number,owner:number,x:number,y:number,vx:number,vy:number,bounces:number,life:number}} Shell
 * @typedef {{id:number,x:number,y:number,type:string,life:number}} Pickup
 * @typedef {{tick:number,maxTicks:number,arena:string,rules:Record<string, number>,
 *   self:Tank,tanks:Tank[],bullets:Shell[],walls:Wall[],pickups:Pickup[]}} TankView
 * @typedef {{turn?:number, throttle?:number, fire?:boolean, use?:boolean}} TankCommand
 */
export default class Bot {
  /** @param {TankView} view 本次独立视图，坐标原点在左上角。 @returns {TankCommand} */
  decide(view) {
    const me = view.self;
    const enemy = view.tanks.find(tank => tank.alive && tank.team !== me.team);
    if (!enemy) return {};
    const angle = Math.atan2(enemy.y - me.y, enemy.x - me.x) - me.angle;
    const delta = Math.atan2(Math.sin(angle), Math.cos(angle));
    return {
      turn: Math.max(-1, Math.min(1, delta * 3)),
      throttle: 0.75,
      fire: Math.abs(delta) < 0.1,
      use: Boolean(me.power),
    };
  }
}
