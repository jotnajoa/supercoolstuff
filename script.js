/* ------------------------------ SPA Router ------------------------------ */
const PAGES = ["intro", "trend", "masculinity", "neighborhoods"];

function setActive(page) {
  const target = PAGES.includes(page) ? page : "intro";
  document.querySelectorAll(".page").forEach(sec => {
    sec.classList.toggle("is-active", sec.id === target);
  });
  document.querySelectorAll(".tab").forEach(tab => {
    const isActive = tab.dataset.page === target;
    tab.classList.toggle("is-active", isActive);
    tab.setAttribute("aria-selected", String(isActive));
  });
}

function handleHash() {
  const page = location.hash.replace("#", "") || "intro";
  setActive(page);
}

function wireTabs() {
  document.querySelectorAll(".tab").forEach(tab => {
    tab.addEventListener("click", e => {
      e.preventDefault();
      const page = tab.dataset.page;
      location.hash = page;
      setActive(page);
    });
  });
}

window.addEventListener("hashchange", handleHash);
window.addEventListener("DOMContentLoaded", () => {
  wireTabs();
  handleHash();
});

/* --------------------------- Trend Page Wiring -------------------------- */
function onEnterTrend() {
  TrendChart.init({
    file: "NYC_Dog_Licensing_Dataset_20251113.csv",
    mount: document.getElementById("trend-chart"),
    topN: 3
  });
}

const observer = new MutationObserver(() => {
  const trendActive = document.getElementById("trend")?.classList.contains("is-active");
  if (trendActive) onEnterTrend();
});
observer.observe(document.getElementById("view"), {
  subtree: true,
  attributes: true,
  attributeFilter: ["class"],
});

/* ------------------------------ Trend Chart ----------------------------- */
const TrendChart = (() => {
  let hasDrawn = false;
  let cleanup = null;

  const state = {
    raw: [],
    series: [],
    years: [],
    nameCol: null,
    yearCol: null
  };

  const palette = d3.schemeTableau10;

  function init({ file, mount, topN = 3 }) {
    if (hasDrawn) return; // draw once per visit
    hasDrawn = true;

    ensureTooltip();
    mount.innerHTML = "Loading…";

    d3.csv(file).then(rows => {
      state.raw = rows;
      const { nameCol, yearGetter } = autodetectColumns(rows);
      state.nameCol = nameCol;

      // Aggregate counts: name -> year -> count
      const agg = rollupCounts(rows, nameCol, yearGetter);

      // Determine year domain
      const years = Array.from(
        new Set(
          Array.from(agg.values())
            .flatMap(m => Array.from(m.keys()))
        )
      ).sort((a, b) => a - b);
      state.years = years;

      // Pick top N names by total across all years
      const topNames = pickTopNames(agg, topN);

      // Build series for drawing
      state.series = toSeries(agg, topNames, years);

      // Draw
      mount.innerHTML = "";
      cleanup = draw(mount, state.series, years);

      // Redraw on resize
      const onResize = () => {
        if (cleanup) cleanup();
        mount.innerHTML = "";
        cleanup = draw(mount, state.series, years);
      };
      window.addEventListener("resize", onResize);
      cleanup = ((prevCleanup => () => {
        prevCleanup && prevCleanup();
        window.removeEventListener("resize", onResize);
      }))(cleanup);
    }).catch(err => {
      console.error(err);
      mount.innerHTML = "Failed to load CSV. Check filename and path.";
    });
  }

  /* ----------------------------- Data utils ---------------------------- */
  function autodetectColumns(rows) {
    const cols = rows.length ? Object.keys(rows[0]) : [];

    const nameCandidates = [
      "AnimalName","animalname","Animal Name","Name","DogName","dog_name"
    ];
    const dateCandidates = [
      "LicenseIssuedDate","LicenseIssueDate","LicenseCreatedDate","License Create Date",
      "LicenseIssued","LicenseCreated","ApplicationDate","IssueDate","CreatedDate",
      "date","Date","Created","Issued"
    ];
    const yearCandidates = ["Year","year","LicenseYear","License Year"];

    const nameCol = firstExisting(cols, nameCandidates)
      || guessByIncludes(cols, "name")
      || cols[0];

    const yearCol = firstExisting(cols, yearCandidates);

    if (yearCol) {
      const yearGetter = d => {
        const y = +d[yearCol];
        return Number.isFinite(y) ? y : null;
      };
      return { nameCol, yearGetter };
    }

    const dateCol = firstExisting(cols, dateCandidates) || guessByIncludes(cols, "date");
    const parseDate = makeDateParser();
    const yearGetter = d => {
      const raw = d[dateCol];
      const y = extractYear(parseDate(raw));
      return y;
    };

    return { nameCol, yearGetter };
  }

  function firstExisting(cols, candidates) {
    return candidates.find(c => cols.includes(c)) || null;
  }

  function guessByIncludes(cols, needle) {
    const lower = needle.toLowerCase();
    return cols.find(c => c.toLowerCase().includes(lower)) || null;
  }

  function makeDateParser() {
    const parsers = [
      d3.timeParse("%Y-%m-%d"),
      d3.timeParse("%m/%d/%Y"),
      d3.timeParse("%m/%d/%y"),
      d3.timeParse("%Y/%m/%d"),
      d3.timeParse("%b %d, %Y"),
      d3.timeParse("%B %d, %Y"),
      d3.timeParse("%Y-%m-%dT%H:%M:%S.%LZ"),
      d3.timeParse("%Y-%m-%dT%H:%M:%S%Z"),
      d3.timeParse("%Y-%m-%dT%H:%M:%S"),
    ];
    return str => {
      if (!str) return null;
      for (const p of parsers) {
        const dt = p(str);
        if (dt) return dt;
      }
      // Fallback: try to pull a 4-digit year from the string
      const m = String(str).match(/(19|20)\\d{2}/);
      if (m) return new Date(Number(m[0]), 0, 1);
      return null;
    };
  }

  function extractYear(date) {
    if (!date || isNaN(+date)) return null;
    return date.getFullYear();
  }

  function rollupCounts(rows, nameCol, yearGetter) {
    const agg = new Map(); // name -> Map(year -> count)
    for (const r of rows) {
      const name = String(r[nameCol] || "").trim();
      if (!name) continue;
      const year = yearGetter(r);
      if (!Number.isFinite(year)) continue;

      if (!agg.has(name)) agg.set(name, new Map());
      const ym = agg.get(name);
      ym.set(year, (ym.get(year) || 0) + 1);
    }
    return agg;
  }

  function pickTopNames(agg, topN) {
    return Array.from(agg.entries())
      .map(([name, ym]) => [name, sumCounts(ym)])
      .sort((a, b) => d3.descending(a[1], b[1]))
      .slice(0, topN)
      .map(([name]) => name);
  }

  function sumCounts(ymap) {
    let s = 0;
    for (const v of ymap.values()) s += v;
    return s;
  }

  function toSeries(agg, names, years) {
    return names.map((name, i) => {
      const ym = agg.get(name) || new Map();
      const values = years.map(y => ({ year: y, value: ym.get(y) || 0 }));
      return { name, color: palette[i % palette.length], values };
    });
  }

  /* ------------------------------ Drawing ------------------------------ */
  function draw(mount, series, years) {
    const margin = { top: 16, right: 120, bottom: 36, left: 52 };
    const width = Math.max(380, mount.clientWidth);
    const height = 420;

    const innerW = width - margin.left - margin.right;
    const innerH = height - margin.top - margin.bottom;

    const x = d3.scaleLinear()
      .domain(d3.extent(years))
      .range([0, innerW]);

    const y = d3.scaleLinear()
      .domain([0, d3.max(series, s => d3.max(s.values, d => d.value)) || 1])
      .nice()
      .range([innerH, 0]);

    const line = d3.line()
      .defined(d => Number.isFinite(d.value))
      .x(d => x(d.year))
      .y(d => y(d.value))
      .curve(d3.curveMonotoneX);

    const svg = d3.select(mount)
      .append("svg")
      .attr("width", width)
      .attr("height", height);

    const g = svg.append("g")
      .attr("transform", `translate(${margin.left},${margin.top})`);

    // Axes
    const xAxis = d3.axisBottom(x).ticks(Math.min(10, years.length)).tickFormat(d3.format("d"));
    const yAxis = d3.axisLeft(y).ticks(6);

    g.append("g")
      .attr("transform", `translate(0,${innerH})`)
      .call(xAxis);

    g.append("g").call(yAxis)
      .append("text")
      .attr("x", 6)
      .attr("y", -10)
      .attr("fill", "#4b5563")
      .attr("font-size", 12)
      .text("# of dogs");

    // Lines
    const lines = g.append("g").attr("class", "lines");

    const seriesG = lines.selectAll(".series")
      .data(series)
      .join("g")
      .attr("class", "series");

    seriesG.append("path")
      .attr("fill", "none")
      .attr("stroke", d => d.color)
      .attr("stroke-width", 2.5)
      .attr("d", d => line(d.values));

    // Right-edge labels
    seriesG.append("text")
      .attr("class", "end-label")
      .attr("text-anchor", "start")
      .attr("alignment-baseline", "middle")
      .attr("font-size", 12)
      .attr("x", x(years[years.length - 1]) + 6)
      .attr("y", d => y(d.values[d.values.length - 1].value))
      .attr("fill", d => d.color)
      .text(d => d.name);

    // Legend (click to toggle)
    const legend = svg.append("g")
      .attr("class", "legend")
      .attr("transform", `translate(${width - margin.right + 16}, ${margin.top})`);

    const legendItem = legend.selectAll(".legend-item")
      .data(series)
      .join("g")
      .attr("class", "legend-item")
      .attr("transform", (_, i) => `translate(0, ${i * 28})`)
      .style("cursor", "pointer")
      .on("click", function (_ev, s) {
        s.hidden = !s.hidden;
        d3.select(this).select("text").attr("opacity", s.hidden ? 0.45 : 1);
        redrawVisibility();
      });

    legendItem.append("rect")
      .attr("width", 16).attr("height", 16).attr("rx", 3)
      .attr("fill", d => d.color);

    legendItem.append("text")
      .attr("x", 22).attr("y", 12)
      .attr("font-size", 12)
      .text(d => d.name);

    function redrawVisibility() {
      seriesG.attr("display", d => d.hidden ? "none" : null);
    }

    // Tooltip and guideline
    const overlay = g.append("rect")
      .attr("class", "overlay")
      .attr("width", innerW)
      .attr("height", innerH)
      .attr("fill", "transparent")
      .style("cursor", "crosshair");

    const guide = g.append("line")
      .attr("y1", 0).attr("y2", innerH)
      .attr("stroke", "#9ca3af")
      .attr("stroke-width", 1.5)
      .attr("stroke-dasharray", "4 4")
      .style("display", "none");

    let pinned = false;
    let pinnedYear = null;

    overlay
      .on("mousemove", (event) => {
        if (pinned) return;
        const [mx] = d3.pointer(event);
        renderAtX(mx);
      })
      .on("mouseleave", () => {
        if (!pinned) {
          guide.style("display", "none");
          hideTooltip();
        }
      })
      .on("click", (event) => {
        const [mx] = d3.pointer(event);
        if (!pinned) {
          pinned = true;
          pinnedYear = yearFromPx(mx);
          renderAtX(mx);
        } else {
          pinned = false;
          pinnedYear = null;
          guide.style("display", "none");
          hideTooltip();
        }
      });

    function yearFromPx(px) {
      const raw = x.invert(px);
      // snap to closest integer year in domain
      const yRound = Math.round(raw);
      // clamp to min/max
      return Math.max(years[0], Math.min(years[years.length - 1], yRound));
    }

    function renderAtX(px) {
      const yr = yearFromPx(px);
      const gx = x(yr);
      guide
        .attr("x1", gx)
        .attr("x2", gx)
        .style("display", null);

      const rows = series
        .filter(s => !s.hidden)
        .map(s => ({
          name: s.name,
          color: s.color,
          value: s.values.find(v => v.year === yr)?.value ?? 0
        }))
        .sort((a, b) => d3.descending(a.value, b.value));

      showTooltip({ year: yr, rows }, svg.node(), margin.left + gx, margin.top + 8);
    }

    // Initial guideline at last year
    renderAtX(x(years[years.length - 1]));

    // Return cleanup
    return () => {
      svg.remove();
      hideTooltip();
    };
  }

  /* ------------------------------ Tooltip ------------------------------ */
  function ensureTooltip() {
    if (!document.getElementById("trend-tooltip")) {
      const el = document.createElement("div");
      el.id = "trend-tooltip";
      el.style.position = "fixed";
      el.style.pointerEvents = "none";
      el.style.background = "rgba(255,255,255,0.96)";
      el.style.border = "1px solid #e5e7eb";
      el.style.borderRadius = "10px";
      el.style.padding = "10px 12px";
      el.style.boxShadow = "0 8px 20px rgba(0,0,0,0.12)";
      el.style.font = "12px/1.4 Inter, system-ui, sans-serif";
      el.style.color = "#0f172a";
      el.style.display = "none";
      document.body.appendChild(el);
    }
  }

  function showTooltip({ year, rows }, svgNode, pageX, pageY) {
    const el = document.getElementById("trend-tooltip");
    const lines = rows.map(r => `
      <div style="display:flex;align-items:center;gap:8px;margin:2px 0">
        <span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${r.color}"></span>
        <span style="min-width:90px">${escapeHtml(r.name)}</span>
        <strong style="margin-left:auto">${r.value.toLocaleString()}</strong>
      </div>
    `).join("");

    el.innerHTML = `<div style="font-weight:700;margin-bottom:6px">${year}</div>${lines}`;
    el.style.display = "block";

    // position near the guideline, but keep inside viewport
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = el.getBoundingClientRect();
    let left = pageX + 18;
    let top = pageY + 18;
    if (left + rect.width + 12 > vw) left = vw - rect.width - 12;
    if (top + rect.height + 12 > vh) top = vh - rect.height - 12;
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }

  function hideTooltip() {
    const el = document.getElementById("trend-tooltip");
    if (el) el.style.display = "none";
  }

  function escapeHtml(s) {
    return String(s)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  return { init };
})();
