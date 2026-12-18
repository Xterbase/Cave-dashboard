/* 지도 확대·이동 (2026-12-14). 지도 칸 크기와 가로세로 비율은 그대로, 안의 지도 그림(과 점 위치)만 같은 배율로 키웁니다.
 * - + / − 버튼, 두 손가락 벌리기·좁히기, 한 손가락으로 끌어 이동(브라우저 기본 스크롤)
 * - 점·CCTV 라벨은 px 고정이라 확대할수록 점 사이가 벌어져 누르기 쉬워짐
 * - 센서를 누르면 확대 상태에서 그 센서가 가운데로 오게 이동 */
(function () {
  var box = document.getElementById('mapBox'), map = document.getElementById('map');
  if (!box || !map) return;
  var bIn = document.getElementById('mzIn'), bOut = document.getElementById('mzOut'), bRs = document.getElementById('mzReset');
  var MIN = 1, MAX = 3.5, z = 1;
  function clamp(v) { return Math.max(MIN, Math.min(MAX, v)); }
  function apply(nz, cx, cy) {            // cx, cy: 확대 중심(칸 안 좌표, px). 그 지점이 제자리에 있도록 스크롤 보정
    nz = clamp(nz);
    var ow = map.offsetWidth, oh = map.offsetHeight, fx = (box.scrollLeft + cx) / ow, fy = (box.scrollTop + cy) / oh;
    z = nz;
    map.style.setProperty('--mz', z.toFixed(3));
    box.classList.toggle('zoomed', z > 1.001);
    var nw = map.offsetWidth, nh = map.offsetHeight;
    box.scrollLeft = fx * nw - cx; box.scrollTop = fy * nh - cy;
    bIn.disabled = z >= MAX - 0.001; bOut.disabled = z <= MIN + 0.001; bRs.hidden = z <= 1.001;
  }
  function step(f) { apply(z * f, box.clientWidth / 2, box.clientHeight / 2); }
  bIn.onclick = function () { step(1.6); };
  bOut.onclick = function () { step(1 / 1.6); if (z < 1.05) apply(1, 0, 0); };
  bRs.onclick = function () { apply(1, 0, 0); box.scrollLeft = 0; box.scrollTop = 0; };
  bOut.disabled = true;

  /* 두 손가락 확대: 터치 이벤트(touch-action 이 pan-x pan-y 라 브라우저 확대와 겹치지 않음) */
  var p0 = null;
  function dist(t) { return Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY); }
  function mid(t) { var r = box.getBoundingClientRect(); return [(t[0].clientX + t[1].clientX) / 2 - r.left, (t[0].clientY + t[1].clientY) / 2 - r.top]; }
  box.addEventListener('touchstart', function (e) { if (e.touches.length === 2) p0 = { d: dist(e.touches), z: z }; else p0 = null; }, { passive: true });
  box.addEventListener('touchmove', function (e) {
    if (e.touches.length !== 2 || !p0) return;
    if (e.cancelable) e.preventDefault();
    var m = mid(e.touches); apply(p0.z * dist(e.touches) / p0.d, m[0], m[1]);
  }, { passive: false });
  box.addEventListener('touchend', function () { p0 = null; }, { passive: true });
  /* 마우스·트랙패드: Ctrl(또는 ⌘) + 휠 */
  box.addEventListener('wheel', function (e) {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault(); var r = box.getBoundingClientRect(); apply(z * Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  /* 센서를 누르면(확대 중일 때만) 선택된 센서가 가운데로 오게 */
  document.getElementById('markers').addEventListener('click', function () {
    if (z <= 1.001) return;
    setTimeout(function () {
      var m = document.querySelector('#markers .mk.ks.sel'); if (!m) return;
      var r = m.getBoundingClientRect(), b = box.getBoundingClientRect();
      var tx = box.scrollLeft + (r.left + r.width / 2 - b.left) - box.clientWidth / 2, ty = box.scrollTop + (r.top + r.height / 2 - b.top) - box.clientHeight / 2;
      box.scrollTo({ left: tx, top: ty, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }, 60);
  });
})();
