// Normalized timing separates preparation, contact/hold, and recovery.
// Angles are local PMX bone rotations in radians, relative to the resting pose.
const ease = (p, a, b) => {
  const t = Math.max(0, Math.min(1, (p - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const hold = (p, a, b, c, d) => ease(p,a,b) - ease(p,c,d);
const rot = (x=0,y=0,z=0) => ({x,y,z});

export const bustMotions = {
  greeting: { label:'打招呼', dur:3.1, pose(p) {
    const notice=hold(p,0,.13,.68,.98), lift=hold(p,.06,.29,.70,.97);
    const wave=hold(p,.26,.36,.40,.49)-.8*hold(p,.42,.52,.55,.64)+.44*hold(p,.58,.67,.69,.77);
    return { 上半身2:rot(.035*notice,.075*notice,-.035*lift), 頭:rot(.035*notice,.07*notice,.075*lift),
      右肩:rot(0,0,-.09*lift),右腕:rot(-.57*lift,.19*lift,-.34*lift),右ひじ:rot(-1.82*lift,-.36*lift,1.41*lift+.1*wave),
      右手首:rot(-.14*lift,.13*wave,.39*wave),左腕:rot(.07*notice,0,.035*notice) };
  }},
  listen: { label:'侧耳听', dur:3.6, pose(p) {
    const turn=hold(p,0,.23,.68,.98), lean=hold(p,.12,.35,.66,.92), nod=hold(p,.54,.65,.66,.81);
    return {上半身:rot(.095*lean,-.09*turn,-.055*lean),首:rot(-.03*turn+.09*nod,.19*turn,-.15*lean),
      頭:rot(.065*nod,.09*turn,-.10*lean),左肩:rot(0,0,.07*lean),左腕:rot(-.26*lean,-.18*lean,.12*lean),
      左ひじ:rot(-.88*lean,.28*lean,-.98*lean),左手首:rot(.07*lean,-.13*lean,-.14*lean)};
  }},
  softLaugh: { label:'掩唇轻笑', dur:3.4, pose(p) {
    const hand=hold(p,.045,.32,.73,.97), tuck=hold(p,0,.24,.66,.95);
    const laugh=hold(p,.34,.40,.41,.50)+.66*hold(p,.52,.58,.59,.69);
    return {上半身2:rot(.045*tuck+.065*laugh,.05*tuck,0),首:rot(.06*tuck+.06*laugh,.12*tuck,-.07*tuck),
      右肩:rot(-.03*laugh,0,-.05*hand),右腕:rot(-.50*hand,.60*hand,0),右ひじ:rot(-1.88*hand,-.60*hand,1.77*hand),
      右手首:rot(.085*hand,.2*hand,.08*laugh),右人指２:rot(0,0,.38*hand),左腕:rot(-.12*tuck,0,.07*tuck)};
  }},
  bow: { label:'鞠躬', dur:3.15, pose(p) {
    const hands=hold(p,0,.21,.78,1), bend=hold(p,.14,.44,.60,.89), head=hold(p,.085,.41,.66,.96);
    return {上半身:rot(.33*bend),上半身2:rot(.14*bend),首:rot(.13*head),頭:rot(.075*head),
      左腕:rot(-.23*hands,-.18*hands,-.06*hands),右腕:rot(-.26*hands,.20*hands,.05*hands),
      左ひじ:rot(-.48*hands,.14*hands,-.62*hands),右ひじ:rot(-.57*hands,-.13*hands,.72*hands),
      右手首:rot(.08*hands,.09*hands,0)};
  }},
  clap: { label:'拍拍手', dur:2.85, pose(p) {
    const lift=hold(p,0,.20,.79,1);
    const beat=hold(p,.24,.32,.33,.43)+hold(p,.44,.52,.53,.64)+.96*hold(p,.66,.73,.74,.85);
    const pose={上半身2:rot(.05*lift+.045*beat),頭:rot(.045*beat)};
    for(const [side,s] of [['右',1],['左',-1]]) {
      pose[side+'肩']=rot(-.04*lift,.04*s*beat,-.04*s*lift);
      pose[side+'腕']=rot(-.46*lift,s*(.09*lift+.32*beat),-s*.13*lift);
      pose[side+'ひじ']=rot(-1.23*lift,-s*.37*lift,s*(1.22*lift+.26*beat));
      pose[side+'手首']=rot(.13*lift,.24*s*lift,.16*s*beat);
    }
    return pose;
  }},
  shy: { label:'害羞', dur:3.65, pose(p) {
    const turn=hold(p,.01,.26,.71,.98), hands=hold(p,.12,.40,.64,.96), peek=hold(p,.53,.65,.69,.84);
    return {上半身:rot(.11*turn,-.14*turn,.05*turn),首:rot(.15*turn-.06*peek,-.20*turn+.17*peek,.12*turn),
      頭:rot(.07*turn,-.09*turn+.1*peek),左肩:rot(0,0,.09*hands),右肩:rot(0,0,-.07*hands),
      左腕:rot(-.42*hands,-.24*hands,.03*hands),左ひじ:rot(-1.15*hands,.36*hands,-1.35*hands),
      右腕:rot(-.35*hands,.30*hands,0),右ひじ:rot(-.84*hands,-.29*hands,.99*hands),左手首:rot(.13*hands,-.14*hands)};
  }},
  think: { label:'思考', dur:3.9, pose(p) {
    const turn=hold(p,0,.26,.61,.94),hand=hold(p,.08,.35,.72,.98),answer=hold(p,.57,.72,.75,.9);
    return {上半身2:rot(-.035*turn,.08*turn),首:rot(-.085*turn+.13*answer,.18*turn,.105*turn),
      右腕:rot(-.25*hand,.44*hand,-.085*hand),右ひじ:rot(-1.66*hand,-.52*hand,1.63*hand),
      右手首:rot(.21*hand,.12*hand,-.14*hand),右中指２:rot(0,0,.55*hand),右薬指２:rot(0,0,.60*hand),
      左腕:rot(-.18*turn,-.09*turn),左ひじ:rot(-.46*turn,.17*turn,-.72*turn)};
  }},
  headshake: { label:'摇头', dur:2.35, pose(p) {
    const shake=hold(p,.04,.21,.23,.40)-.86*hold(p,.24,.43,.45,.62)+.40*hold(p,.49,.66,.67,.83);
    const hand=hold(p,.10,.37,.68,.98);
    return {首:rot(.035*hand,.24*shake),頭:rot(0,.13*shake,-.04*hand),上半身2:rot(-.045*hand,-.06*shake),
      左腕:rot(-.35*hand,-.19*hand,.11*hand),左ひじ:rot(-1.02*hand,.24*hand,-1.12*hand),
      左手首:rot(-.16*hand,-.25*hand,.16*shake)};
  }},
};
