(function () {
  "use strict";

  var STORAGE_KEY = "dockclock.demo.v1";
  var CARRIER = "Red Mesa Freight";
  var TZ = "America/Chicago";
  var REMIND_SENT_DAYS = 3;
  var REMIND_ACK_DAYS = 7;
  var ALERT_BEFORE_MS = 30 * 60 * 1000;
  var DRIVERS = ["Elena Vasquez", "Marcus Hale", "Priya Shah", "Owen Briggs", "Denise Okonkwo"];
  var STATUS_RANK = { drafted: 0, sent: 1, acknowledged: 2, disputed: 3, short_paid: 4, paid: 5 };
  var STATUS_META = {
    drafted: ["Drafted", "neutral"],
    sent: ["Sent", "info"],
    acknowledged: ["Acknowledged", "info"],
    paid: ["Paid", "ok"],
    disputed: ["Disputed", "hot"],
    short_paid: ["Short-paid", "warn"]
  };
  var TYPE_LABEL = { detention: "Detention", lumper: "Lumper", layover: "Layover", tonu: "TONU" };
  var ASK = {
    detention: "a detention claim",
    lumper: "a lumper reimbursement",
    layover: "a layover claim",
    tonu: "a truck-ordered-not-used (TONU) claim"
  };
  var SUBJECT_TYPE = {
    detention: "Detention claim",
    lumper: "Lumper reimbursement",
    layover: "Layover",
    tonu: "TONU"
  };
  var BILLING_RULE = "Billable time is dwell past free time, rounded up to the next 15 minutes, times the hourly rate. A cap on the rate confirmation, when there is one, limits the claim.";
  var VAGUE_SAMPLE = "SAMPLE RATE CONFIRMATION\nBroker: Sample Broker (fictional)\n\nDetention may apply if the driver is held. Call your rep if the dock runs long. Accessorials per broker policy.\n";

  var moneyFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  var db = null;
  var storageOk = true;
  var lastSig = "";
  var toastTimer = 0;
  var ui = freshUi();

  function freshUi() {
    return {
      parseText: "",
      parseResult: null,
      parseError: "",
      rateconName: "",
      claimQuery: "",
      claimFilter: "all",
      checkin: {},
      checkinError: "",
      modal: null,
      returnFocus: null
    };
  }

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function roundMoney(n) {
    return Math.round(Number(n) * 100) / 100;
  }

  function money(n) {
    var v = Number(n);
    if (!Number.isFinite(v)) v = 0;
    return moneyFmt.format(roundMoney(v));
  }

  function cents(n) {
    return Math.round(Number(n) * 100);
  }

  function trimNum(n) {
    var x = Number(n);
    if (!Number.isFinite(x)) return "";
    if (Math.abs(x - Math.round(x)) < 0.001) return String(Math.round(x));
    return String(Math.round(x * 100) / 100);
  }

  function formatHM(min) {
    var total = Math.round(Number(min) || 0);
    var sign = total < 0 ? "-" : "";
    total = Math.abs(total);
    var h = Math.floor(total / 60);
    var m = total % 60;
    return sign + h + " h " + String(m).padStart(2, "0") + " m";
  }

  function formatClock(ms) {
    var total = Math.max(0, Math.floor(Math.abs(ms) / 1000));
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    var pad = function (n) { return String(n).padStart(2, "0"); };
    if (h > 0) return h + ":" + pad(m) + ":" + pad(s);
    return m + ":" + pad(s);
  }

  function formatWhen(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return new Intl.DateTimeFormat("en-US", {
      timeZone: TZ,
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short"
    }).format(d);
  }

  function formatHours(min) {
    if (min == null || !Number.isFinite(min)) return "—";
    return (min / 60).toFixed(1) + " h";
  }

  function formatPct(rate) {
    if (rate == null || !Number.isFinite(rate)) return "—";
    return (rate * 100).toFixed(1) + "%";
  }

  function formatDays(n) {
    if (n == null || !Number.isFinite(n)) return "—";
    return n.toFixed(1) + " days";
  }

  function sameNum(a, b) {
    if (a == null && b == null) return true;
    if (a == null || b == null) return false;
    return Math.abs(Number(a) - Number(b)) < 0.001;
  }

  function byId(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function getBroker(id) {
    return byId(db.brokers, id) || { id: id, name: "Unknown broker", desk: "" };
  }

  function getFacility(id) {
    return byId(db.facilities, id) || { id: id, name: "Unknown facility", city: "", state: "", kind: "" };
  }

  function getRateCon(id) {
    return byId(db.rateCons, id);
  }

  function snapshotTerms(rc) {
    rc = rc || {};
    return {
      name: rc.name || "",
      freeHours: rc.freeHours == null ? null : Number(rc.freeHours),
      hourlyRate: rc.hourlyRate == null ? null : Number(rc.hourlyRate),
      noticeMinutes: rc.noticeMinutes == null ? null : Number(rc.noticeMinutes),
      cap: rc.cap == null || rc.cap === "" ? null : Number(rc.cap),
      summary: rc.summary || "",
      layover: rc.layover == null ? null : Number(rc.layover),
      lumperLimit: rc.lumperLimit == null ? null : Number(rc.lumperLimit),
      tonu: rc.tonu == null ? null : Number(rc.tonu)
    };
  }

  function summarize(t) {
    var bits = [];
    if (t.freeHours != null) bits.push(trimNum(t.freeHours) + " h free");
    if (t.hourlyRate != null) bits.push(money(t.hourlyRate) + "/hr");
    if (t.noticeMinutes != null) bits.push("notice " + t.noticeMinutes + " min");
    bits.push(t.cap == null ? "no cap on file" : "cap " + money(t.cap));
    return bits.join(" · ");
  }

  function parseRateCon(text) {
    var src = String(text || "");
    var excerpts = {};
    var notes = [];

    function first(regexes) {
      for (var i = 0; i < regexes.length; i++) {
        var m = src.match(regexes[i]);
        if (m) return m;
      }
      return null;
    }

    function toHours(n, unit) {
      var v = Number(n);
      if (!Number.isFinite(v)) return null;
      if (String(unit || "").toLowerCase().charAt(0) === "m") return Math.round((v / 60) * 1000) / 1000;
      return v;
    }

    function toMinutes(n, unit) {
      var v = Number(n);
      if (!Number.isFinite(v)) return null;
      if (String(unit || "").toLowerCase().charAt(0) === "h") return Math.round(v * 60);
      return Math.round(v);
    }

    var free = first([
      /free\s*time\s*[:\-]?\s*(\d+(?:\.\d+)?)\s*(hours|hrs|hour|hr|minutes|mins|min)\b/i,
      /(\d+(?:\.\d+)?)\s*(hours|hrs|hour|hr)\s*(?:of\s+)?free\b/i,
      /detention\s+(?:begins|starts|after)(?:\s+after)?\s+(\d+(?:\.\d+)?)\s*(hours|hrs|hour|hr)\b/i
    ]);
    var freeHours = null;
    if (free) {
      freeHours = toHours(free[1], free[2]);
      excerpts.freeHours = free[0];
    }

    var rate = src.match(/\$\s*(\d+(?:\.\d+)?)\s*(?:per\s+hour|per\s+hr|\/\s*hour|\/\s*hr)\b/i);
    if (!rate) rate = src.match(/detention\s+rate\s*[:\-]?\s*\$\s*(\d+(?:\.\d+)?)/i);
    var hourlyRate = rate ? Number(rate[1]) : null;
    if (rate) excerpts.hourlyRate = rate[0];

    var notice = first([
      /notice\s+(?:required|window)\s*[:\-]?\s*(\d+(?:\.\d+)?)\s*(hours|hrs|hour|hr|minutes|mins|min)\b/i,
      /notif(?:y|ication)(?:\s+\w+){0,8}?\s+within\s+(\d+(?:\.\d+)?)\s*(hours|hrs|hour|hr|minutes|mins|min)\b/i,
      /within\s+(\d+(?:\.\d+)?)\s*(hours|hrs|hour|hr|minutes|mins|min)\b\s+of\s+(?:free\s*time|detention)/i
    ]);
    var noticeMinutes = notice ? toMinutes(notice[1], notice[2]) : null;
    if (notice) excerpts.noticeMinutes = notice[0];

    var cap = null;
    var capRe = /(maximum|not to exceed|nte|\bcap\b|\bmax\b)([^\d$]{0,40})\$\s*(\d+(?:\.\d+)?)/gi;
    var capMatch;
    while ((capMatch = capRe.exec(src))) {
      var prefix = src.slice(Math.max(0, capMatch.index - 8), capMatch.index + capMatch[1].length + 1);
      if (/no\s+(cap|max)/i.test(prefix)) continue;
      cap = Number(capMatch[3]);
      excerpts.cap = capMatch[0];
      break;
    }

    var layoverM = src.match(/\blayover\s*[:\-]?\s*\$\s*(\d+(?:\.\d+)?)/i);
    var layover = layoverM ? Number(layoverM[1]) : null;
    if (layoverM) excerpts.layover = layoverM[0];

    var lumperM = src.match(/\blumper\b[\s\S]{0,100}?\$\s*(\d+(?:\.\d+)?)/i);
    var lumperLimit = lumperM ? Number(lumperM[1]) : null;
    if (lumperM) excerpts.lumperLimit = lumperM[0];

    var tonuM = src.match(/(?:\bTONU\b|truck\s+ordered\s+not\s+used|truck\s+order\s+not\s+used)[\s\S]{0,80}?\$\s*(\d+(?:\.\d+)?)/i);
    var tonu = tonuM ? Number(tonuM[1]) : null;
    if (tonuM) excerpts.tonu = tonuM[0];

    if (cap == null && /no\s+cap/i.test(src)) {
      notes.push("The text says there is no cap. The cap is left blank, so detention math will not stop at a dollar limit.");
    }
    if (lumperLimit == null && /\blumper\b/i.test(src)) {
      notes.push("Lumper is mentioned, but no dollar amount was found nearby.");
    }
    if (layover == null && /\blayover\b/i.test(src)) {
      notes.push("Layover is mentioned, but no dollar amount was found on that line.");
    }
    if (tonu == null && (/\bTONU\b/i.test(src) || /truck\s+ordered\s+not\s+used/i.test(src))) {
      notes.push("TONU is mentioned, but no dollar amount was found nearby.");
    }
    var any = [freeHours, hourlyRate, noticeMinutes, cap, layover, lumperLimit, tonu].some(function (v) { return v != null; });
    if (!any) {
      notes.push("No detention or accessorial terms matched. This demo parser only reads explicit free time, hourly rates, notice windows, dollar caps, layover, lumper, and TONU lines.");
    }

    return {
      freeHours: freeHours,
      hourlyRate: hourlyRate,
      noticeMinutes: noticeMinutes,
      cap: cap,
      layover: layover,
      lumperLimit: lumperLimit,
      tonu: tonu,
      excerpts: excerpts,
      notes: notes
    };
  }

  function computeDetention(checkIn, checkOut, terms) {
    terms = terms || {};
    var empty = {
      dwellMin: 0, freeMin: 0, rawBillableMin: 0, billableMin: 0,
      uncapped: 0, amount: 0, capped: false, cap: terms.cap == null ? null : Number(terms.cap),
      rate: Number(terms.hourlyRate) || 0, invalid: true
    };
    if (terms.freeHours == null || terms.hourlyRate == null || !checkIn || !checkOut) return empty;
    var start = new Date(checkIn).getTime();
    var end = new Date(checkOut).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end)) return empty;
    var dwellSec = Math.max(0, Math.round((end - start) / 1000));
    var freeSec = Math.round(Number(terms.freeHours) * 3600);
    var rawSec = Math.max(0, dwellSec - freeSec);
    var step = 15 * 60;
    var billableSec = rawSec === 0 ? 0 : Math.ceil(rawSec / step) * step;
    var rate = Number(terms.hourlyRate);
    var uncapped = roundMoney((billableSec / 3600) * rate);
    var cap = terms.cap == null || terms.cap === "" ? null : Number(terms.cap);
    var capped = cap != null && uncapped > cap + 0.001;
    return {
      dwellMin: dwellSec / 60,
      freeMin: freeSec / 60,
      rawBillableMin: rawSec / 60,
      billableMin: billableSec / 60,
      uncapped: uncapped,
      amount: capped ? roundMoney(cap) : uncapped,
      capped: capped,
      cap: cap,
      rate: rate,
      invalid: false
    };
  }

  function claimAmount(claim) {
    if (!claim) return 0;
    if (claim.type === "detention") return computeDetention(claim.checkIn, claim.checkOut, claim.terms).amount;
    if (claim.type === "lumper") {
      var receipt = Number(claim.receiptAmount);
      var limit = claim.limitAmount == null ? receipt : Number(claim.limitAmount);
      if (!Number.isFinite(receipt)) return 0;
      return roundMoney(Math.min(receipt, limit));
    }
    var flat = Number(claim.flatAmount);
    return Number.isFinite(flat) ? roundMoney(flat) : 0;
  }

  function recoveredOf(claim) {
    if (!claim) return 0;
    if (claim.status === "paid") return claimAmount(claim);
    if (claim.status === "short_paid") return roundMoney(Number(claim.paidAmount) || 0);
    return 0;
  }

  function explain(claim) {
    if (claim.type === "detention") {
      var m = computeDetention(claim.checkIn, claim.checkOut, claim.terms);
      var rounded = Math.abs(m.billableMin - m.rawBillableMin) > 0.05;
      var sentence;
      if (m.invalid) sentence = "Detention math needs a check-in, a check-out, free time, and an hourly rate.";
      else if (m.amount === 0) sentence = "No billable time past free time. Claim amount $0.00.";
      else if (m.capped) sentence = formatHM(m.billableMin) + " × " + money(m.rate) + "/hr = " + money(m.uncapped) + ", cap " + money(m.cap) + " → " + money(m.amount);
      else sentence = formatHM(m.billableMin) + " × " + money(m.rate) + "/hr = " + money(m.amount);
      return {
        amount: m.amount,
        sentence: sentence,
        rows: [
          ["Check-in", formatWhen(claim.checkIn)],
          ["Check-out", formatWhen(claim.checkOut)],
          ["Dwell", formatHM(m.dwellMin)],
          ["Free time", formatHM(m.freeMin)],
          ["Past free time", formatHM(m.rawBillableMin)],
          ["Billable", formatHM(m.billableMin) + (rounded ? " (rounded up to 15 min)" : "")],
          ["Rate", money(m.rate) + " / hour"],
          ["Before cap", money(m.uncapped)],
          ["Cap", m.cap == null ? "None on this rate confirmation" : money(m.cap)],
          ["Claim amount", money(m.amount)]
        ]
      };
    }
    if (claim.type === "lumper") {
      var amount = claimAmount(claim);
      var receipt = Number(claim.receiptAmount) || 0;
      var limit = claim.limitAmount == null ? null : Number(claim.limitAmount);
      var sentence = limit == null
        ? "Receipt " + money(receipt) + " → claim " + money(amount) + "."
        : "Receipt " + money(receipt) + " and limit " + money(limit) + " → claim " + money(amount) + ".";
      return {
        amount: amount,
        sentence: sentence,
        rows: [
          ["Receipt", money(receipt)],
          ["Lumper limit", limit == null ? "None on this rate confirmation" : money(limit)],
          ["Claim amount", money(amount)]
        ]
      };
    }
    var flatAmount = claimAmount(claim);
    var label = claim.type === "tonu" ? "TONU on the rate confirmation" : "Layover on the rate confirmation";
    return {
      amount: flatAmount,
      sentence: label + ": " + money(flatAmount) + ".",
      rows: [
        [label, money(flatAmount)],
        ["Claim amount", money(flatAmount)]
      ]
    };
  }

  function isNoticeLate(claim) {
    if (!claim || !claim.noticeSentAt || !claim.checkIn || !claim.terms || claim.terms.freeHours == null || claim.terms.noticeMinutes == null) return false;
    var freeEnd = new Date(claim.checkIn).getTime() + Number(claim.terms.freeHours) * 3600000;
    var windowEnd = freeEnd + Number(claim.terms.noticeMinutes) * 60000;
    return new Date(claim.noticeSentAt).getTime() > windowEnd + 500;
  }

  function noticeLines(claim) {
    if (!claim || claim.type !== "detention") return [];
    if (!claim.noticeSentAt) return ["Detention notice: not marked sent in DockClock."];
    var freeEnd = new Date(claim.checkIn).getTime() + Number(claim.terms.freeHours) * 3600000;
    var windowEnd = freeEnd + Number(claim.terms.noticeMinutes) * 60000;
    var late = new Date(claim.noticeSentAt).getTime() > windowEnd + 500;
    return [
      "Detention notice recorded: " + formatWhen(claim.noticeSentAt),
      "Notice window ended: " + formatWhen(new Date(windowEnd).toISOString()),
      late ? "The recorded notice is outside that window." : "The recorded notice is inside that window."
    ];
  }

  function buildClaimEmail(claim, broker, facility) {
    var info = explain(claim);
    var lines = [
      "Hello " + broker.name + ",",
      "",
      CARRIER + " is submitting " + (ASK[claim.type] || "a claim") + " for load " + claim.loadNumber + ".",
      "",
      "Facility: " + facility.name + ", " + facility.city + ", " + facility.state,
      "Driver: " + claim.driverName + ", " + claim.truck
    ];
    if (claim.eventNote) lines.push(claim.eventNote);
    lines.push("");
    info.rows.forEach(function (row) { lines.push(row[0] + ": " + row[1]); });
    lines.push("");
    lines.push(info.sentence);
    noticeLines(claim).forEach(function (line) { lines.push(line); });
    if (claim.terms && claim.terms.summary) lines.push("Rate confirmation: " + claim.terms.summary);
    lines.push("");
    lines.push("Please confirm the claim and the expected pay date.");
    lines.push("");
    lines.push(CARRIER + " (fictional sample carrier)");
    lines.push("Back office");
    lines.push("");
    lines.push(claim.approvedAt
      ? "Approved " + formatWhen(claim.approvedAt) + " by a person. DockClock does not send email."
      : "Draft for a person to approve. DockClock does not send email.");
    return {
      subject: (SUBJECT_TYPE[claim.type] || "Claim") + " — Load " + claim.loadNumber + " — " + facility.name + " — " + money(info.amount),
      body: lines.join("\n")
    };
  }

  function buildNotice(stop, broker, facility, rc, prepared, frozen) {
    var terms = snapshotTerms(rc);
    var start = new Date(stop.checkIn).getTime();
    var freeEnd = new Date(start + Number(terms.freeHours) * 3600000);
    var windowLine = terms.noticeMinutes == null
      ? "Notice window: not stated on the rate confirmation loaded for this stop."
      : "Notice window ends: " + formatWhen(new Date(freeEnd.getTime() + Number(terms.noticeMinutes) * 60000).toISOString()) + " (" + terms.noticeMinutes + " minutes after free time).";
    var capLine = terms.cap == null ? "No detention cap is on file." : "Cap: " + money(terms.cap) + ".";
    var lines = [
      "Hello " + broker.name + ",",
      "",
      "This is notice from " + CARRIER + " that detention applies, or is about to apply, on load " + stop.loadNumber + ".",
      "",
      "Facility: " + facility.name + ", " + facility.city + ", " + facility.state,
      "Driver: " + stop.driverName + ", " + stop.truck,
      "Check-in: " + formatWhen(stop.checkIn),
      "Free time ends: " + formatWhen(freeEnd.toISOString()) + " (" + formatHM(Number(terms.freeHours) * 60) + " free).",
      windowLine,
      "Detention rate: " + money(terms.hourlyRate) + " per hour. " + capLine,
      "",
      "Please confirm receipt.",
      "",
      CARRIER + " (fictional sample carrier)",
      "Dispatch",
      "",
      frozen
        ? "Approved " + formatWhen(prepared.toISOString()) + " by a person. DockClock does not send email."
        : "Draft for a person to approve. DockClock does not send email."
    ];
    return {
      subject: "Detention notice — Load " + stop.loadNumber + " — " + facility.name,
      body: lines.join("\n")
    };
  }

  function books(claims) {
    var recovered = 0, unbilled = 0, disputed = 0, shortGap = 0, open = 0, total = 0;
    claims.forEach(function (c) {
      var billed = cents(claimAmount(c));
      var rec = cents(recoveredOf(c));
      total += billed;
      recovered += rec;
      if (c.status === "drafted") unbilled += billed;
      else if (c.status === "disputed") disputed += billed;
      else if (c.status === "short_paid") shortGap += Math.max(0, billed - rec);
      else if (c.status === "sent" || c.status === "acknowledged") open += billed;
    });
    var left = unbilled + disputed + shortGap;
    return {
      recovered: recovered / 100,
      unbilled: unbilled / 100,
      disputed: disputed / 100,
      shortGap: shortGap / 100,
      open: open / 100,
      left: left / 100,
      total: total / 100
    };
  }

  function reminderInfo(claim, now) {
    var due = null;
    var kind = null;
    if (claim.status === "sent" && claim.sentAt) {
      kind = "sent";
      due = new Date(claim.sentAt).getTime() + REMIND_SENT_DAYS * 86400000;
    } else if (claim.status === "acknowledged" && claim.acknowledgedAt) {
      kind = "ack";
      due = new Date(claim.acknowledgedAt).getTime() + REMIND_ACK_DAYS * 86400000;
    } else return null;
    var snoozeUntil = claim.followUpSnoozeUntil ? new Date(claim.followUpSnoozeUntil).getTime() : 0;
    return { due: due, kind: kind, active: now >= due && now >= snoozeUntil };
  }

  function stopPhase(stop, rc, now) {
    var t = typeof now === "number" ? now : Date.now();
    var terms = snapshotTerms(rc || {});
    var start = new Date(stop.checkIn).getTime();
    var freeEnd = start + Number(terms.freeHours) * 3600000;
    var noticeMin = terms.noticeMinutes == null ? null : Number(terms.noticeMinutes);
    var windowEnd = noticeMin == null ? null : freeEnd + noticeMin * 60000;
    var phase = "on_time";
    if (t >= freeEnd) phase = "detention";
    else if (t >= freeEnd - ALERT_BEFORE_MS) phase = "ending";
    var notice = "not_due";
    if (stop.noticeSentAt) notice = "sent";
    else if (windowEnd != null && phase === "detention" && t >= windowEnd) notice = "missed";
    else if (stop.noticeApprovedAt) notice = "approved";
    else if (phase !== "on_time") notice = "due";
    return { phase: phase, notice: notice, freeEnd: freeEnd, windowEnd: windowEnd, terms: terms };
  }

  function rateConFromText(id, brokerId, name, sourceText) {
    var parsed = parseRateCon(sourceText);
    if (parsed.freeHours == null || parsed.hourlyRate == null || parsed.noticeMinutes == null) {
      throw new Error("Seed rate confirmation did not parse: " + id);
    }
    var rc = {
      id: id,
      brokerId: brokerId,
      name: name,
      sourceText: sourceText,
      userAdded: false,
      freeHours: parsed.freeHours,
      hourlyRate: parsed.hourlyRate,
      noticeMinutes: parsed.noticeMinutes,
      cap: parsed.cap,
      layover: parsed.layover,
      lumperLimit: parsed.lumperLimit,
      tonu: parsed.tonu,
      summary: ""
    };
    rc.summary = summarize(rc);
    return rc;
  }

  function blankClaim() {
    return {
      stopId: null,
      checkIn: null,
      checkOut: null,
      noticeSentAt: null,
      flatAmount: null,
      receiptAmount: null,
      limitAmount: null,
      eventNote: "",
      approvedAt: null,
      sentAt: null,
      acknowledgedAt: null,
      paidAt: null,
      paidAmount: null,
      disputedAt: null,
      disputeNote: "",
      shortPaidAt: null,
      followUpSnoozeUntil: null,
      emailSubject: null,
      emailBody: null
    };
  }

  function buildSeed(now) {
    if (now == null) now = Date.now();
    var brokers = [
      { id: "brk_harlow", name: "Harlow Brokerage", desk: "Sample desk H-104" },
      { id: "brk_pine", name: "Pine Street Logistics", desk: "Sample desk P-220" },
      { id: "brk_cedar", name: "Cedar & Holt Freight", desk: "Sample desk C-018" },
      { id: "brk_mesa", name: "Mesa Range Brokers", desk: "Sample desk M-077" }
    ];
    var facilities = [
      { id: "fac_riverbend", name: "Riverbend Distribution", city: "Joliet", state: "IL", kind: "Dry DC" },
      { id: "fac_northgate", name: "Northgate Cold Storage", city: "Omaha", state: "NE", kind: "Reefer" },
      { id: "fac_harbor", name: "Harborline Warehouse", city: "Savannah", state: "GA", kind: "Dry DC" },
      { id: "fac_redclay", name: "Red Clay Foods", city: "Macon", state: "GA", kind: "Food plant" },
      { id: "fac_kiln", name: "Kiln & Co. Plant", city: "Toledo", state: "OH", kind: "Plant" },
      { id: "fac_plainsend", name: "Plainsend Grocery DC", city: "Kansas City", state: "MO", kind: "Grocery DC" }
    ];
    var rateCons = [
      rateConFromText("rc_harlow", "brk_harlow", "Harlow Brokerage — standard dry",
        "SAMPLE RATE CONFIRMATION\nBroker: Harlow Brokerage (fictional)\nCarrier: Red Mesa Freight (fictional)\n\nDetention: 2 hours free, then $50 per hour. Notify broker within 30 minutes of free time expiring. Detention cap $300.\nLayover: $250 per night after the driver is held overnight.\nLumper: reimbursed with receipt, up to $150.\nTONU: $200 if the truck is cancelled within 2 hours of the pickup appointment.\n"),
      rateConFromText("rc_pine", "brk_pine", "Pine Street Logistics — reefer",
        "SAMPLE RATE CONFIRMATION\nBroker: Pine Street Logistics (fictional)\n\nFREE TIME: 2 hours\nDETENTION RATE: $75/hr\nNOTICE REQUIRED: 15 minutes after free time expires\nMAXIMUM DETENTION $400\nLayover: $300 if held past the appointment day.\nLumper fees reimbursed against a receipt up to $200.\nTruck ordered not used: $250.\n"),
      rateConFromText("rc_cedar", "brk_cedar", "Cedar & Holt — no cap",
        "SAMPLE RATE CONFIRMATION\nBroker: Cedar & Holt Freight (fictional)\n\nFree time: 2 hours at shipper and receiver.\nDetention rate: $40 per hour with no cap stated.\nNotify the broker within 60 minutes after free time ends.\nLayover: $200 per day.\nLumper: up to $100 with a receipt.\nTONU: $150.\n"),
      rateConFromText("rc_mesa", "brk_mesa", "Mesa Range — 90-minute free time",
        "SAMPLE RATE CONFIRMATION\nBroker: Mesa Range Brokers (fictional)\n\nDetention begins after 1.5 hours free time at $60 per hour. Notice window: 30 minutes. Not to exceed $250.\nLayover: $250.\nLumper reimbursed up to $125.\nTONU: $175 when the load is cancelled after the truck is dispatched.\n")
    ];

    function rcOf(id) { return byId(rateCons, id); }

    var owenCheck = now - 180 * 60000;
    var owenFreeEnd = owenCheck + 1.5 * 3600000;
    var owenSent = owenFreeEnd + 10 * 60000;
    var stops = [
      {
        id: "stp_4488", loadNumber: "RM-4488", driverName: DRIVERS[0], truck: "Truck 14",
        brokerId: "brk_harlow", facilityId: "fac_riverbend", rateConId: "rc_harlow",
        checkIn: new Date(now - 140 * 60000).toISOString(), checkOut: null,
        noticeApprovedAt: null, noticeSentAt: null, noticeSubject: null, noticeBody: null
      },
      {
        id: "stp_4491", loadNumber: "RM-4491", driverName: DRIVERS[1], truck: "Truck 7",
        brokerId: "brk_pine", facilityId: "fac_northgate", rateConId: "rc_pine",
        checkIn: new Date(now - 102 * 60000).toISOString(), checkOut: null,
        noticeApprovedAt: null, noticeSentAt: null, noticeSubject: null, noticeBody: null
      },
      {
        id: "stp_4496", loadNumber: "RM-4496", driverName: DRIVERS[2], truck: "Truck 22",
        brokerId: "brk_cedar", facilityId: "fac_harbor", rateConId: "rc_cedar",
        checkIn: new Date(now - 40 * 60000).toISOString(), checkOut: null,
        noticeApprovedAt: null, noticeSentAt: null, noticeSubject: null, noticeBody: null
      },
      {
        id: "stp_4479", loadNumber: "RM-4479", driverName: DRIVERS[3], truck: "Truck 3",
        brokerId: "brk_mesa", facilityId: "fac_kiln", rateConId: "rc_mesa",
        checkIn: new Date(owenCheck).toISOString(), checkOut: null,
        noticeApprovedAt: new Date(owenSent - 2 * 60000).toISOString(),
        noticeSentAt: new Date(owenSent).toISOString(),
        noticeSubject: null, noticeBody: null
      }
    ];
    var owen = byId(stops, "stp_4479");
    var owenNotice = buildNotice(owen, byId(brokers, owen.brokerId), byId(facilities, owen.facilityId), rcOf(owen.rateConId), new Date(owen.noticeApprovedAt), true);
    owen.noticeSubject = owenNotice.subject;
    owen.noticeBody = owenNotice.body;

    function makeDetention(spec) {
      var rc = rcOf(spec.rateConId);
      var checkOutMs = now - spec.endAgoH * 3600000;
      var checkInMs = checkOutMs - spec.dwellH * 3600000;
      var freeEndMs = checkInMs + Number(rc.freeHours) * 3600000;
      var noticeAt = freeEndMs + (spec.noticeLate ? 2 * 3600000 : 10 * 60000);
      var sentAt = spec.sentAgoH == null ? null : new Date(now - spec.sentAgoH * 3600000).toISOString();
      var claim = blankClaim();
      claim.id = spec.id;
      claim.type = "detention";
      claim.status = spec.status;
      claim.loadNumber = spec.load;
      claim.driverName = spec.driver;
      claim.truck = spec.truck;
      claim.brokerId = spec.brokerId;
      claim.facilityId = spec.facilityId;
      claim.rateConId = spec.rateConId;
      claim.checkIn = new Date(checkInMs).toISOString();
      claim.checkOut = new Date(checkOutMs).toISOString();
      claim.terms = snapshotTerms(rc);
      claim.noticeSentAt = new Date(noticeAt).toISOString();
      claim.approvedAt = sentAt ? new Date(new Date(sentAt).getTime() - 3600000).toISOString() : null;
      claim.sentAt = sentAt;
      claim.acknowledgedAt = spec.ackAgoH == null ? null : new Date(now - spec.ackAgoH * 3600000).toISOString();
      claim.paidAt = spec.status === "paid" ? new Date(now - spec.paidAgoH * 3600000).toISOString() : null;
      claim.paidAmount = spec.paidAmount == null ? null : spec.paidAmount;
      claim.disputedAt = spec.status === "disputed" ? new Date(now - spec.disputedAgoH * 3600000).toISOString() : null;
      claim.disputeNote = spec.disputeNote || "";
      claim.shortPaidAt = spec.status === "short_paid" ? new Date(now - spec.paidAgoH * 3600000).toISOString() : null;
      claim.createdAt = new Date(checkOutMs + 15 * 60000).toISOString();
      return claim;
    }

    function makeAccessorial(spec) {
      var rc = rcOf(spec.rateConId);
      if (spec.type === "tonu" && rc.tonu == null) throw new Error("Missing TONU on " + rc.id);
      if (spec.type === "layover" && rc.layover == null) throw new Error("Missing layover on " + rc.id);
      if (spec.type === "lumper" && rc.lumperLimit == null) throw new Error("Missing lumper on " + rc.id);
      var sentAt = spec.sentAgoH == null ? null : new Date(now - spec.sentAgoH * 3600000).toISOString();
      var claim = blankClaim();
      claim.id = spec.id;
      claim.type = spec.type;
      claim.status = spec.status;
      claim.loadNumber = spec.load;
      claim.driverName = spec.driver;
      claim.truck = spec.truck;
      claim.brokerId = spec.brokerId;
      claim.facilityId = spec.facilityId;
      claim.rateConId = spec.rateConId;
      claim.terms = snapshotTerms(rc);
      claim.flatAmount = spec.type === "lumper" ? null : (spec.type === "tonu" ? rc.tonu : rc.layover);
      claim.receiptAmount = spec.type === "lumper" ? spec.receiptAmount : null;
      claim.limitAmount = spec.type === "lumper" ? rc.lumperLimit : null;
      claim.eventNote = spec.eventNote || "";
      claim.approvedAt = sentAt ? new Date(new Date(sentAt).getTime() - 3600000).toISOString() : null;
      claim.sentAt = sentAt;
      claim.acknowledgedAt = spec.ackAgoH == null ? null : new Date(now - spec.ackAgoH * 3600000).toISOString();
      claim.paidAt = spec.status === "paid" ? new Date(now - spec.paidAgoH * 3600000).toISOString() : null;
      claim.paidAmount = spec.paidAmount == null ? null : spec.paidAmount;
      claim.disputedAt = spec.status === "disputed" ? new Date(now - spec.disputedAgoH * 3600000).toISOString() : null;
      claim.disputeNote = spec.disputeNote || "";
      claim.shortPaidAt = spec.status === "short_paid" ? new Date(now - spec.paidAgoH * 3600000).toISOString() : null;
      claim.createdAt = sentAt ? new Date(new Date(sentAt).getTime() - 5 * 3600000).toISOString() : new Date(now - 48 * 3600000).toISOString();
      return claim;
    }

    var claims = [
      makeDetention({ id: "clm_rc_harlow_paid", load: "RM-4412", driver: DRIVERS[4], truck: "Truck 19", brokerId: "brk_harlow", facilityId: "fac_redclay", rateConId: "rc_harlow", dwellH: 5.5, endAgoH: 12 * 24, status: "paid", sentAgoH: 11 * 24, ackAgoH: 10 * 24, paidAgoH: 6 * 24 }),
      makeDetention({ id: "clm_ng_pine_paid", load: "RM-4401", driver: DRIVERS[1], truck: "Truck 7", brokerId: "brk_pine", facilityId: "fac_northgate", rateConId: "rc_pine", dwellH: 6, endAgoH: 20 * 24, status: "paid", sentAgoH: 19 * 24, ackAgoH: 18 * 24, paidAgoH: 14 * 24 }),
      makeDetention({ id: "clm_ps_cedar_short", load: "RM-4388", driver: DRIVERS[0], truck: "Truck 14", brokerId: "brk_cedar", facilityId: "fac_plainsend", rateConId: "rc_cedar", dwellH: 8, endAgoH: 15 * 24, status: "short_paid", paidAmount: 100, sentAgoH: 14 * 24, ackAgoH: 13 * 24, paidAgoH: 9 * 24 }),
      makeDetention({ id: "clm_kiln_mesa_ack", load: "RM-4374", driver: DRIVERS[2], truck: "Truck 22", brokerId: "brk_mesa", facilityId: "fac_kiln", rateConId: "rc_mesa", dwellH: 5, endAgoH: 12 * 24, status: "acknowledged", sentAgoH: 11 * 24, ackAgoH: 10 * 24 }),
      makeDetention({ id: "clm_hb_harlow_sent", load: "RM-4366", driver: DRIVERS[3], truck: "Truck 3", brokerId: "brk_harlow", facilityId: "fac_harbor", rateConId: "rc_harlow", dwellH: 4, endAgoH: 6 * 24, status: "sent", sentAgoH: 5 * 24 }),
      makeDetention({ id: "clm_rb_mesa_dispute", load: "RM-4352", driver: DRIVERS[4], truck: "Truck 19", brokerId: "brk_mesa", facilityId: "fac_riverbend", rateConId: "rc_mesa", dwellH: 7, endAgoH: 9 * 24, status: "disputed", noticeLate: true, sentAgoH: 8 * 24, disputedAgoH: 4 * 24, disputeNote: "Broker says the detention notice missed the 30-minute window." }),
      makeDetention({ id: "clm_rc_cedar_draft", load: "RM-4340", driver: DRIVERS[1], truck: "Truck 7", brokerId: "brk_cedar", facilityId: "fac_redclay", rateConId: "rc_cedar", dwellH: 4.25, endAgoH: 2 * 24, status: "drafted" }),
      makeDetention({ id: "clm_rb_harlow_paid", load: "RM-4328", driver: DRIVERS[0], truck: "Truck 14", brokerId: "brk_harlow", facilityId: "fac_riverbend", rateConId: "rc_harlow", dwellH: 6, endAgoH: 18 * 24, status: "paid", sentAgoH: 17 * 24, ackAgoH: 16 * 24, paidAgoH: 12 * 24 }),
      makeDetention({ id: "clm_rb_mesa_short", load: "RM-4311", driver: DRIVERS[3], truck: "Truck 3", brokerId: "brk_mesa", facilityId: "fac_riverbend", rateConId: "rc_mesa", dwellH: 5, endAgoH: 16 * 24, status: "short_paid", paidAmount: 80, sentAgoH: 15 * 24, ackAgoH: 14 * 24, paidAgoH: 10 * 24 }),
      makeDetention({ id: "clm_ps_pine_paid", load: "RM-4295", driver: DRIVERS[4], truck: "Truck 19", brokerId: "brk_pine", facilityId: "fac_plainsend", rateConId: "rc_pine", dwellH: 3, endAgoH: 8 * 24, status: "paid", sentAgoH: 7 * 24, ackAgoH: 6 * 24, paidAgoH: 4 * 24 }),
      makeDetention({ id: "clm_rc_harlow_sent", load: "RM-4284", driver: DRIVERS[2], truck: "Truck 22", brokerId: "brk_harlow", facilityId: "fac_redclay", rateConId: "rc_harlow", dwellH: 3.5, endAgoH: 2 * 24, status: "sent", sentAgoH: 24 }),
      makeDetention({ id: "clm_hb_pine_paid", load: "RM-4270", driver: DRIVERS[1], truck: "Truck 7", brokerId: "brk_pine", facilityId: "fac_harbor", rateConId: "rc_pine", dwellH: 4.5, endAgoH: 22 * 24, status: "paid", sentAgoH: 21 * 24, ackAgoH: 20 * 24, paidAgoH: 16 * 24 }),
      makeDetention({ id: "clm_hb_cedar_paid", load: "RM-4255", driver: DRIVERS[3], truck: "Truck 3", brokerId: "brk_cedar", facilityId: "fac_harbor", rateConId: "rc_cedar", dwellH: 2.5, endAgoH: 7 * 24, status: "paid", sentAgoH: 6 * 24, ackAgoH: 5.5 * 24, paidAgoH: 4 * 24 }),
      makeDetention({ id: "clm_ng_harlow_paid", load: "RM-4240", driver: DRIVERS[0], truck: "Truck 14", brokerId: "brk_harlow", facilityId: "fac_northgate", rateConId: "rc_harlow", dwellH: 3, endAgoH: 4 * 24, status: "paid", sentAgoH: 3.5 * 24, ackAgoH: 3 * 24, paidAgoH: 2 * 24 }),
      makeAccessorial({ id: "clm_ng_harlow_lumper", type: "lumper", load: "RM-4333", driver: DRIVERS[0], truck: "Truck 14", brokerId: "brk_harlow", facilityId: "fac_northgate", rateConId: "rc_harlow", receiptAmount: 135, eventNote: "Sample lumper receipt from Northgate Cold Storage.", status: "acknowledged", sentAgoH: 3 * 24, ackAgoH: 2 * 24 }),
      makeAccessorial({ id: "clm_kiln_mesa_tonu", type: "tonu", load: "RM-4302", driver: DRIVERS[3], truck: "Truck 3", brokerId: "brk_mesa", facilityId: "fac_kiln", rateConId: "rc_mesa", eventNote: "Load cancelled after Red Mesa Freight dispatched Truck 3 toward Kiln & Co. Plant.", status: "paid", sentAgoH: 6 * 24, ackAgoH: 5 * 24, paidAgoH: 3 * 24 }),
      makeAccessorial({ id: "clm_hb_pine_layover", type: "layover", load: "RM-4266", driver: DRIVERS[2], truck: "Truck 22", brokerId: "brk_pine", facilityId: "fac_harbor", rateConId: "rc_pine", eventNote: "Driver held overnight after delivery at Harborline Warehouse.", status: "sent", sentAgoH: 24 })
    ];

    claims.forEach(function (claim) {
      if (claim.status === "drafted") return;
      var email = buildClaimEmail(claim, byId(brokers, claim.brokerId), byId(facilities, claim.facilityId));
      claim.emailSubject = email.subject;
      claim.emailBody = email.body;
    });

    return {
      version: 1,
      seededAt: new Date(now).toISOString(),
      seq: 5000,
      brokers: brokers,
      facilities: facilities,
      rateCons: rateCons,
      stops: stops,
      claims: claims
    };
  }

  function nextId(prefix) {
    db.seq = (db.seq || 5000) + 1;
    return prefix + "_" + db.seq;
  }

  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
      storageOk = true;
    } catch (err) {
      storageOk = false;
    }
    var warn = document.getElementById("storage-warning");
    if (warn) warn.hidden = storageOk;
    var note = document.getElementById("storage-note");
    if (note) note.textContent = storageOk ? "Changes save in this browser." : "Local storage is blocked in this browser.";
  }

  function loadDb() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.version === 1 && Array.isArray(parsed.claims) && Array.isArray(parsed.stops) && Array.isArray(parsed.rateCons) && Array.isArray(parsed.brokers) && Array.isArray(parsed.facilities)) {
          storageOk = true;
          return parsed;
        }
      }
    } catch (err) {
      storageOk = false;
    }
    var fresh = buildSeed(Date.now());
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
      storageOk = true;
    } catch (err) {
      storageOk = false;
    }
    return fresh;
  }

  function go(hash) {
    if (location.hash !== hash) location.hash = hash;
    render({ fromRoute: true });
  }

  function route() {
    var raw = (location.hash || "").replace(/^#/, "");
    if (!raw) raw = "dashboard";
    var parts = raw.split("/");
    var page = parts[0];
    var id = parts[1] ? decodeURIComponent(parts[1]) : null;
    if (["dashboard", "stops", "claims", "scorecards", "ratecons"].indexOf(page) === -1) return { page: "dashboard", id: null };
    return { page: page, id: id };
  }

  function toast(message) {
    var el = document.getElementById("toast");
    if (!el) return;
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 4600);
  }

  function modalError(message) {
    var el = document.getElementById("modal-error");
    if (el) el.textContent = message;
  }

  function closeModal() {
    ui.modal = null;
    var root = document.getElementById("modal-root");
    if (root) root.innerHTML = "";
    document.body.classList.remove("modal-open");
    var shell = document.getElementById("app-shell");
    if (shell) shell.removeAttribute("inert");
    var back = ui.returnFocus;
    ui.returnFocus = null;
    if (back && typeof back.focus === "function" && document.contains(back)) back.focus();
  }

  function openModal(opts) {
    ui.returnFocus = document.activeElement;
    ui.modal = { onSubmit: opts.onSubmit };
    var root = document.getElementById("modal-root");
    root.innerHTML =
      '<div class="modal-back"><div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title">' +
      '<h2 id="modal-title">' + esc(opts.title) + "</h2>" +
      '<form id="modal-form">' + opts.body +
      '<p id="modal-error" class="field-error" role="alert"></p>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-action="close-modal">Cancel</button>' +
      '<button type="submit" class="btn btn-primary">' + esc(opts.confirmLabel) + "</button></div></form></div></div>";
    document.body.classList.add("modal-open");
    document.getElementById("app-shell").setAttribute("inert", "");
    var focusEl = root.querySelector("input, textarea, .btn-primary");
    if (focusEl) focusEl.focus();
  }

  function chip(text, kind) {
    return '<span class="chip ' + kind + '">' + esc(text) + "</span>";
  }

  function actionBtn(action, id, label, cls, extra) {
    return '<button type="button" class="btn ' + cls + '" data-action="' + action + '" data-id="' + esc(id) + '"' + (extra || "") + ">" + label + "</button>";
  }

  function findClaim(id) {
    return byId(db.claims, id);
  }

  function findStop(id) {
    return byId(db.stops, id);
  }

  function needsDispatcher(stop, now) {
    if (!stop || stop.checkOut) return false;
    var rc = getRateCon(stop.rateConId);
    if (!rc) return false;
    var phase = stopPhase(stop, rc, now);
    return (phase.phase === "ending" || phase.phase === "detention") && !stop.noticeSentAt;
  }

  function liveAccrualTotal(now) {
    var total = 0;
    db.stops.forEach(function (stop) {
      if (stop.checkOut) return;
      var rc = getRateCon(stop.rateConId);
      if (!rc) return;
      total += computeDetention(stop.checkIn, new Date(now).toISOString(), snapshotTerms(rc)).amount;
    });
    return roundMoney(total);
  }

  function currentNotice(stop) {
    if (stop.noticeSubject && stop.noticeBody) return { subject: stop.noticeSubject, body: stop.noticeBody, frozen: true };
    var draft = buildNotice(stop, getBroker(stop.brokerId), getFacility(stop.facilityId), getRateCon(stop.rateConId), new Date(), false);
    return { subject: draft.subject, body: draft.body, frozen: false };
  }

  function currentEmail(claim) {
    if (claim.emailSubject && claim.emailBody) return { subject: claim.emailSubject, body: claim.emailBody, frozen: true };
    return Object.assign(buildClaimEmail(claim, getBroker(claim.brokerId), getFacility(claim.facilityId)), { frozen: false });
  }

  function countdownText(checkIn, freeHours, now) {
    var left = new Date(checkIn).getTime() + Number(freeHours) * 3600000 - now;
    if (left >= 0) return "Free time left " + formatClock(left);
    return "Detention " + formatClock(-left);
  }

  function noticeWindowText(stop, terms, now) {
    if (stop.noticeSentAt) return "Notice marked sent " + formatWhen(stop.noticeSentAt);
    if (terms.noticeMinutes == null) return "No notice window on this rate confirmation.";
    var freeEnd = new Date(stop.checkIn).getTime() + Number(terms.freeHours) * 3600000;
    var windowEnd = freeEnd + Number(terms.noticeMinutes) * 60000;
    if (now < freeEnd) return "Free time ends in " + formatClock(freeEnd - now) + ". Notice window stays open " + terms.noticeMinutes + " min after that.";
    if (now <= windowEnd) return "Notice window closes in " + formatClock(windowEnd - now);
    return "Notice window missed by " + formatClock(now - windowEnd);
  }

  function timeline(claim, facility) {
    var events = [];
    function add(t, label, detail) {
      if (!t) return;
      events.push({ t: t, label: label, detail: detail || "" });
    }
    if (claim.type === "detention") {
      add(claim.checkIn, "Checked in", "Free-time clock started");
      if (claim.checkIn && claim.terms && claim.terms.freeHours != null) {
        var freeEnd = new Date(new Date(claim.checkIn).getTime() + Number(claim.terms.freeHours) * 3600000).toISOString();
        add(freeEnd, "Free time ended", formatHM(Number(claim.terms.freeHours) * 60) + " free");
      }
      if (claim.noticeSentAt) {
        add(claim.noticeSentAt, isNoticeLate(claim) ? "Detention notice recorded outside the window" : "Detention notice recorded inside the window", "A person marked it sent. DockClock did not email the broker.");
      }
      add(claim.checkOut, "Checked out", facility ? facility.name : "");
    } else {
      add(claim.createdAt, (TYPE_LABEL[claim.type] || "Accessorial") + " noted", claim.eventNote);
    }
    add(claim.createdAt, "Claim packet drafted", TYPE_LABEL[claim.type] || "Claim");
    add(claim.approvedAt, "Draft approved by a person", "Not sent by DockClock");
    add(claim.sentAt, "Marked sent", "Recorded by the desk. DockClock did not email anyone.");
    add(claim.acknowledgedAt, "Marked acknowledged", "");
    add(claim.disputedAt, "Marked disputed", claim.disputeNote);
    add(claim.shortPaidAt, "Marked short-paid", claim.paidAmount != null ? money(claim.paidAmount) + " of " + money(claimAmount(claim)) : "");
    if (claim.status === "paid") add(claim.paidAt, "Marked paid", money(recoveredOf(claim)));
    events.sort(function (a, b) { return new Date(a.t) - new Date(b.t) || a.label.localeCompare(b.label); });
    return events;
  }

  function facilityRows() {
    var linked = {};
    db.claims.forEach(function (c) { if (c.stopId) linked[c.stopId] = true; });
    return db.facilities.map(function (f) {
      var maths = [];
      db.claims.forEach(function (c) {
        if (c.facilityId === f.id && c.type === "detention" && c.checkIn && c.checkOut) maths.push(computeDetention(c.checkIn, c.checkOut, c.terms));
      });
      db.stops.forEach(function (s) {
        if (s.facilityId !== f.id || !s.checkOut || linked[s.id]) return;
        var rc = getRateCon(s.rateConId);
        if (!rc || rc.freeHours == null) return;
        maths.push(computeDetention(s.checkIn, s.checkOut, snapshotTerms(rc)));
      });
      var claims = db.claims.filter(function (c) { return c.facilityId === f.id; });
      var avgDwell = maths.length ? maths.reduce(function (s, m) { return s + m.dwellMin; }, 0) / maths.length : null;
      var avgPast = maths.length ? maths.reduce(function (s, m) { return s + m.rawBillableMin; }, 0) / maths.length : null;
      var billed = claims.reduce(function (s, c) { return s + claimAmount(c); }, 0);
      var recovered = claims.reduce(function (s, c) { return s + recoveredOf(c); }, 0);
      return { f: f, loads: maths.length, hits: maths.filter(function (m) { return m.rawBillableMin > 0.5; }).length, avgDwell: avgDwell, avgPast: avgPast, billed: roundMoney(billed), recovered: roundMoney(recovered) };
    }).filter(function (row) { return row.loads > 0 || row.billed > 0; })
      .sort(function (a, b) { return (b.avgPast || 0) - (a.avgPast || 0); });
  }

  function brokerRows() {
    return db.brokers.map(function (b) {
      var claims = db.claims.filter(function (c) { return c.brokerId === b.id; });
      var filed = claims.filter(function (c) { return c.status !== "drafted"; });
      var billed = filed.reduce(function (s, c) { return s + claimAmount(c); }, 0);
      var recovered = filed.reduce(function (s, c) { return s + recoveredOf(c); }, 0);
      var payDays = filed.filter(function (c) {
        return (c.status === "paid" || c.status === "short_paid") && c.sentAt && (c.paidAt || c.shortPaidAt);
      }).map(function (c) { return (new Date(c.paidAt || c.shortPaidAt) - new Date(c.sentAt)) / 86400000; });
      return {
        b: b,
        filed: filed.length,
        drafts: claims.length - filed.length,
        billed: roundMoney(billed),
        recovered: roundMoney(recovered),
        rate: billed > 0 ? recovered / billed : null,
        shorts: claims.filter(function (c) { return c.status === "short_paid"; }).length,
        disputes: claims.filter(function (c) { return c.status === "disputed"; }).length,
        avgPay: payDays.length ? payDays.reduce(function (s, n) { return s + n; }, 0) / payDays.length : null
      };
    }).sort(function (a, b) { return (a.rate == null ? 2 : a.rate) - (b.rate == null ? 2 : b.rate); });
  }

  function visibleClaims() {
    var q = String(ui.claimQuery || "").trim().toLowerCase();
    return db.claims.filter(function (c) {
      if (ui.claimFilter !== "all" && c.status !== ui.claimFilter) return false;
      if (!q) return true;
      var broker = getBroker(c.brokerId);
      var facility = getFacility(c.facilityId);
      var hay = [c.loadNumber, c.driverName, c.truck, c.status, c.type, broker.name, facility.name, facility.city].join(" ").toLowerCase();
      return hay.indexOf(q) !== -1;
    }).sort(function (a, b) {
      return (STATUS_RANK[a.status] - STATUS_RANK[b.status]) || (claimAmount(b) - claimAmount(a));
    });
  }

  function suggestLoad() {
    var max = 4500;
    db.stops.concat(db.claims).forEach(function (item) {
      var m = String(item.loadNumber).match(/(\d+)/);
      if (m) max = Math.max(max, Number(m[1]));
    });
    return "RM-" + (max + 1);
  }

  function checkinDefaults() {
    if (ui.checkin.load == null || ui.checkin.load === "") ui.checkin.load = suggestLoad();
    if (!ui.checkin.driver) ui.checkin.driver = DRIVERS[0];
    if (!ui.checkin.truck) ui.checkin.truck = "Truck 12";
    if (!ui.checkin.facility) ui.checkin.facility = db.facilities[0].id;
    if (!ui.checkin.broker) ui.checkin.broker = db.brokers[0].id;
    if (!ui.checkin.ratecon) {
      var match = db.rateCons.filter(function (r) { return r.brokerId === ui.checkin.broker; })[0] || db.rateCons[0];
      ui.checkin.ratecon = match ? match.id : "";
    }
  }

  function safePct(part, whole) {
    if (!whole) return "0%";
    var n = Math.max(0, Math.min(100, (part / whole) * 100));
    return (Math.round(n * 10) / 10) + "%";
  }

  function renderDashboard() {
    var book = books(db.claims);
    var now = Date.now();
    var denom = book.recovered + book.open + book.left;
    var alerts = db.stops.filter(function (s) { return needsDispatcher(s, now); });
    var reminders = db.claims.filter(function (c) {
      var info = reminderInfo(c, now);
      return info && info.active;
    });
    var facilities = facilityRows().slice(0, 3);
    var label = "Recovered " + money(book.recovered) + ", still open " + money(book.open) + ", left on the table " + money(book.left) + ".";
    var html = "";
    html += '<div class="stat-grid">';
    html += '<article class="stat rec"><p class="stat-label">Recovered</p><p class="stat-value" id="stat-recovered">' + esc(money(book.recovered)) + '</p><p class="stat-note">Marked paid, including the paid portion of short-pays.</p></article>';
    html += '<article class="stat"><p class="stat-label">Unbilled</p><p class="stat-value" id="stat-unbilled">' + esc(money(book.unbilled)) + '</p><p class="stat-note">Drafts not marked sent. Included in left on the table.</p></article>';
    html += '<article class="stat left"><p class="stat-label">Left on the table</p><p class="stat-value" id="stat-left">' + esc(money(book.left)) + '</p><p class="stat-note">Unbilled drafts, disputed amounts, and short-pay gaps.</p></article>';
    html += "</div>";
    html += '<section class="panel"><h2>How the sample book adds up</h2>';
    html += '<div class="compare" role="img" aria-label="' + esc(label) + '">';
    html += '<span class="seg-rec" style="width:' + safePct(book.recovered, denom) + '"></span>';
    html += '<span class="seg-open" style="width:' + safePct(book.open, denom) + '"></span>';
    html += '<span class="seg-left" style="width:' + safePct(book.left, denom) + '"></span></div>';
    html += '<ul class="legend"><li><i class="i-rec"></i>Recovered ' + esc(money(book.recovered)) + '</li><li><i class="i-open"></i>Still open ' + esc(money(book.open)) + '</li><li><i class="i-left"></i>Left on the table ' + esc(money(book.left)) + "</li></ul>";
    html += "<p>Recovered + still open + left on the table = " + esc(money(book.total)) + " in this fictional sample book. Still open is money already marked sent or acknowledged. It is not counted as lost.</p>";
    html += '<dl class="kv">';
    html += "<div><dt>Unbilled drafts</dt><dd>" + esc(money(book.unbilled)) + "</dd></div>";
    html += "<div><dt>Disputed</dt><dd>" + esc(money(book.disputed)) + "</dd></div>";
    html += "<div><dt>Short-paid gap</dt><dd>" + esc(money(book.shortGap)) + "</dd></div>";
    html += "<div><dt>Accruing if you checked out now</dt><dd data-live-accrual>" + esc(money(liveAccrualTotal(now))) + "</dd></div>";
    html += "</dl><p class=\"rule\">Accruing time is not in the book until you check the driver out.</p></section>";
    html += '<div class="split">';
    html += '<section class="panel"><h2>Needs a dispatcher</h2>';
    if (!alerts.length) html += '<p class="empty">No stop needs a notice right now. The alert starts 30 minutes before free time ends.</p>';
    else {
      html += '<ul class="stack">';
      alerts.forEach(function (s) {
        var phase = stopPhase(s, getRateCon(s.rateConId), now);
        html += "<li><a href=\"#stops\">" + esc(s.loadNumber) + " · " + esc(getFacility(s.facilityId).name) + "</a><br><span class=\"meta\">" + esc(countdownText(s.checkIn, phase.terms.freeHours, now)) + "</span></li>";
      });
      html += "</ul>";
    }
    html += "</section>";
    html += '<section class="panel"><h2>Follow-up reminders</h2>';
    html += "<p class=\"rule\">" + REMIND_SENT_DAYS + " days after a claim is marked sent with no acknowledgement, and " + REMIND_ACK_DAYS + " days after acknowledgement with no payment. These prompts do not send email.</p>";
    if (!reminders.length) html += '<p class="empty">No follow-up is due.</p>';
    else {
      html += '<ul class="stack">';
      reminders.forEach(function (c) {
        html += '<li><a href="#claims/' + esc(c.id) + '">' + esc(c.loadNumber) + " · " + esc(money(claimAmount(c))) + "</a><br><span class=\"meta\">" + esc(getBroker(c.brokerId).name) + " · " + esc(STATUS_META[c.status][0]) + "</span></li>";
      });
      html += "</ul>";
    }
    html += "</section></div>";
    html += '<section class="panel"><h2>Facilities holding trucks longest</h2><p class="rule">Average time past free time, fictional sample loads only. <a href="#scorecards">Full scorecards</a></p><ul class="stack">';
    facilities.forEach(function (row) {
      html += "<li><strong>" + esc(row.f.name) + "</strong> · " + esc(row.f.city) + ", " + esc(row.f.state) + "<br><span class=\"meta\">" + esc(formatHours(row.avgPast)) + " past free time · " + esc(formatHours(row.avgDwell)) + " average dwell</span></li>";
    });
    html += "</ul></section>";
    return html;
  }

  function renderStops() {
    var now = Date.now();
    checkinDefaults();
    var live = db.stops.filter(function (s) { return !s.checkOut; }).map(function (s) {
      return { stop: s, phase: stopPhase(s, getRateCon(s.rateConId), now) };
    }).sort(function (a, b) {
      var order = { detention: 0, ending: 1, on_time: 2 };
      return order[a.phase.phase] - order[b.phase.phase];
    });
    var alerts = live.filter(function (row) { return needsDispatcher(row.stop, now); }).length;
    var html = "";
    if (alerts) {
      html += '<div class="alert-bar"><strong>' + alerts + (alerts === 1 ? " stop needs" : " stops need") + " a dispatcher.</strong> Free time is ending or detention has started, and the broker notice is not marked sent.</div>";
    }
    html += '<div class="stop-list">';
    live.forEach(function (row) {
      var stop = row.stop;
      var phase = row.phase;
      var facility = getFacility(stop.facilityId);
      var broker = getBroker(stop.brokerId);
      var terms = phase.terms;
      var math = computeDetention(stop.checkIn, new Date(now).toISOString(), terms);
      var notice = currentNotice(stop);
      var phaseLabel = phase.phase === "detention" ? "Detention running" : phase.phase === "ending" ? "Free time ending" : "Inside free time";
      var phaseKind = phase.phase === "detention" ? "hot" : phase.phase === "ending" ? "warn" : "ok";
      var noticeLabel = { not_due: "Notice not due", due: "Notice due", approved: "Notice approved", sent: "Notice sent", missed: "Notice window missed" }[phase.notice];
      var noticeKind = phase.notice === "sent" ? "ok" : phase.notice === "missed" ? "hot" : phase.notice === "approved" ? "info" : phase.notice === "due" ? "warn" : "neutral";
      html += '<article class="stop phase-' + phase.phase + '">';
      html += "<div><div class=\"chips\">" + chip(phaseLabel, phaseKind) + chip(noticeLabel, noticeKind) + "</div>";
      html += "<h2>" + esc(stop.loadNumber) + " · " + esc(stop.driverName) + "</h2>";
      html += '<p class="meta">' + esc(stop.truck) + " · " + esc(facility.name) + ", " + esc(facility.city) + " " + esc(facility.state) + " · " + esc(broker.name) + "</p>";
      html += '<p class="clock" data-countdown data-checkin="' + esc(stop.checkIn) + '" data-free="' + esc(terms.freeHours) + '">' + esc(countdownText(stop.checkIn, terms.freeHours, now)) + "</p>";
      html += '<p class="meta" data-notice-left data-checkin="' + esc(stop.checkIn) + '" data-free="' + esc(terms.freeHours) + '" data-notice="' + esc(terms.noticeMinutes == null ? "" : terms.noticeMinutes) + '" data-sent="' + (stop.noticeSentAt ? "yes" : "no") + '" data-sent-at="' + esc(stop.noticeSentAt || "") + '">' + esc(noticeWindowText(stop, terms, now)) + "</p>";
      html += '<p class="money-lg"><span class="sr-only">Amount if checked out now </span><span data-accrual data-checkin="' + esc(stop.checkIn) + '" data-free="' + esc(terms.freeHours) + '" data-rate="' + esc(terms.hourlyRate) + '" data-cap="' + esc(terms.cap == null ? "" : terms.cap) + '">' + esc(money(math.amount)) + "</span></p>";
      html += '<p class="hint">' + esc(terms.summary || "No rate-confirmation summary") + "</p>";
      html += '<details class="draft"><summary>Read notice draft</summary>';
      html += '<p class="subject"><strong>Subject.</strong> ' + esc(notice.subject) + "</p>";
      html += '<pre class="email">' + esc(notice.body) + "</pre>";
      html += '<p class="hint">' + (notice.frozen ? "Frozen when you approved it." : "Live draft. The clock keeps moving until you approve.") + "</p></details></div>";
      html += '<div class="actions">';
      if (!stop.noticeSentAt && !stop.noticeApprovedAt) {
        var approveClass = phase.phase === "on_time" ? "btn-ghost" : "btn-amber";
        var approveLabel = phase.notice === "missed" ? "Approve notice anyway" : (phase.phase === "on_time" ? "Approve notice early" : "Approve detention notice");
        html += actionBtn("approve-notice", stop.id, esc(approveLabel) + ' <span class="sr-only">for ' + esc(stop.loadNumber) + "</span>", approveClass);
      }
      if (!stop.noticeSentAt) {
        var sentExtra = stop.noticeApprovedAt ? "" : ' aria-disabled="true" data-disabled-reason="Approve the notice before you record it as sent."';
        var sentLabel = phase.notice === "missed" ? "Record notice sent (window missed)" : "Mark notice sent";
        html += actionBtn("mark-notice-sent", stop.id, esc(sentLabel) + ' <span class="sr-only">for ' + esc(stop.loadNumber) + ". This does not email the broker.</span>", "btn-primary", sentExtra);
      }
      html += actionBtn("open-checkout", stop.id, 'Check out <span class="sr-only">' + esc(stop.driverName) + " on " + esc(stop.loadNumber) + "</span>", "btn-ghost");
      html += "</div></article>";
    });
    html += "</div>";
    var recent = db.stops.filter(function (s) { return s.checkOut; }).slice().sort(function (a, b) { return new Date(b.checkOut) - new Date(a.checkOut); }).slice(0, 5);
    if (recent.length) {
      html += '<section class="panel"><h2>Recent check-outs</h2><ul class="stack">';
      recent.forEach(function (s) {
        var claim = db.claims.filter(function (c) { return c.stopId === s.id; })[0];
        html += "<li>" + esc(s.loadNumber) + " · " + esc(getFacility(s.facilityId).name) + " · " + esc(formatWhen(s.checkOut));
        html += claim ? ' · <a href="#claims/' + esc(claim.id) + '">Open claim</a>' : " · No detention claim";
        html += "</li>";
      });
      html += "</ul></section>";
    }
    html += '<section class="panel"><h2>Log a check-in</h2><p class="rule">Simulated check-in. This does not read an ELD or a phone. Free time starts at the moment you save.</p>';
    if (ui.checkinError) html += '<p id="checkin-error" class="field-error" role="alert" tabindex="-1">' + esc(ui.checkinError) + "</p>";
    html += '<form id="checkin-form" class="form-grid" autocomplete="off">';
    html += '<div><label for="checkin-load">Load number</label><input id="checkin-load" name="load" value="' + esc(ui.checkin.load) + '" required></div>';
    html += '<div><label for="checkin-truck">Truck</label><input id="checkin-truck" name="truck" value="' + esc(ui.checkin.truck) + '" required></div>';
    html += '<div><label for="checkin-driver">Driver</label><select id="checkin-driver" name="driver">';
    DRIVERS.forEach(function (name) {
      html += '<option value="' + esc(name) + '"' + (name === ui.checkin.driver ? " selected" : "") + ">" + esc(name) + "</option>";
    });
    html += "</select></div>";
    html += '<div><label for="checkin-broker">Broker</label><select id="checkin-broker" name="broker">';
    db.brokers.forEach(function (b) {
      html += '<option value="' + esc(b.id) + '"' + (b.id === ui.checkin.broker ? " selected" : "") + ">" + esc(b.name) + "</option>";
    });
    html += '</select></div><div><label for="checkin-facility">Facility</label><select id="checkin-facility" name="facility">';
    db.facilities.forEach(function (f) {
      html += '<option value="' + esc(f.id) + '"' + (f.id === ui.checkin.facility ? " selected" : "") + ">" + esc(f.name) + "</option>";
    });
    html += '</select></div><div><label for="checkin-ratecon">Rate confirmation</label><select id="checkin-ratecon" name="ratecon">';
    db.rateCons.forEach(function (r) {
      html += '<option value="' + esc(r.id) + '"' + (r.id === ui.checkin.ratecon ? " selected" : "") + ">" + esc(r.name) + "</option>";
    });
    html += '</select></div><div class="span-2"><button class="btn btn-primary" type="submit">Start free-time clock</button></div></form></section>';
    return html;
  }

  function claimActions(claim) {
    var id = claim.id;
    var sr = ' <span class="sr-only">for ' + esc(claim.loadNumber) + "</span>";
    var html = "";
    if (claim.status === "drafted") {
      if (!claim.approvedAt) html += actionBtn("approve-claim", id, "Approve draft" + sr, "btn-amber");
      var extra = claim.approvedAt ? "" : ' aria-disabled="true" data-disabled-reason="Approve the draft before you mark it sent."';
      html += actionBtn("mark-sent", id, "Mark sent" + sr, "btn-primary", extra);
    }
    if (claim.status === "sent") html += actionBtn("mark-ack", id, "Mark acknowledged" + sr, "btn-primary");
    if (claim.status === "acknowledged" || claim.status === "disputed") html += actionBtn("open-paid", id, "Mark paid" + sr, "btn-primary");
    if (claim.status === "sent") html += actionBtn("open-paid", id, "Mark paid" + sr, "btn-ghost");
    if (claim.status === "sent" || claim.status === "acknowledged" || claim.status === "disputed") {
      html += actionBtn("open-short", id, "Mark short-paid" + sr, "btn-ghost");
    }
    if (claim.status === "sent" || claim.status === "acknowledged") html += actionBtn("open-dispute", id, "Mark disputed" + sr, "btn-ghost");
    if (claim.status === "disputed") html += actionBtn("mark-ack", id, "Mark acknowledged" + sr, "btn-ghost");
    var info = reminderInfo(claim, Date.now());
    if (info && info.active) html += actionBtn("snooze", id, "Snooze reminder 2 days" + sr, "btn-ghost");
    return html;
  }

  function renderClaimDetail(claim) {
    if (!claim) return '<div class="panel"><p class="empty">That claim is not in this sample book.</p><a class="back-link" href="#claims">All claims</a></div>';
    var broker = getBroker(claim.brokerId);
    var facility = getFacility(claim.facilityId);
    var info = explain(claim);
    var email = currentEmail(claim);
    var meta = STATUS_META[claim.status] || ["Unknown", "neutral"];
    var remind = reminderCopy(claim);
    var html = '<div class="panel claim-detail">';
    html += '<a class="back-link" href="#claims">All claims</a>';
    html += '<div class="chips">' + chip(meta[0], meta[1]) + chip(TYPE_LABEL[claim.type] || claim.type, "neutral") + "</div>";
    html += "<h2>" + esc(claim.loadNumber) + " · " + esc(money(info.amount)) + "</h2>";
    html += '<p class="meta">' + esc(claim.driverName) + " · " + esc(claim.truck) + "<br>" + esc(facility.name) + ", " + esc(facility.city) + ", " + esc(facility.state) + "<br>" + esc(broker.name) + " · " + esc(broker.desk) + "</p>";
    html += '<p class="formula">' + esc(info.sentence) + "</p>";
    if (remind) html += '<p class="alert-bar">' + esc(remind) + "</p>";
    html += '<div class="actions">' + claimActions(claim) + "</div>";
    html += "<h3>Amount</h3><dl class=\"math\">";
    info.rows.forEach(function (row) {
      html += "<div><dt>" + esc(row[0]) + "</dt><dd>" + esc(row[1]) + "</dd></div>";
    });
    html += "</dl>";
    html += '<p class="rule">' + esc(claim.type === "lumper"
      ? "A lumper claim is the lesser of the receipt and the limit on the rate confirmation."
      : claim.type === "detention"
        ? BILLING_RULE
        : "Layover and TONU use the flat amount the demo parser read on the rate confirmation.") + "</p>";
    html += "<h3>Rate confirmation</h3>";
    html += "<p>" + esc(claim.terms && claim.terms.summary ? claim.terms.summary : "No summary stored.") + ' <a href="#ratecons">Open the library</a></p>';
    html += "<h3>Timeline</h3><ol class=\"timeline\">";
    timeline(claim, facility).forEach(function (event) {
      html += "<li><span class=\"tl-time\">" + esc(formatWhen(event.t)) + '</span><span class="tl-label">' + esc(event.label) + "</span>";
      if (event.detail) html += '<span class="tl-detail">' + esc(event.detail) + "</span>";
      html += "</li>";
    });
    html += "</ol>";
    html += "<h3>Draft email</h3>";
    html += '<p class="subject"><strong>Subject.</strong> ' + esc(email.subject) + "</p>";
    html += '<pre class="email">' + esc(email.body) + "</pre>";
    html += '<p class="hint">' + (email.frozen ? "Frozen when you approved it. Marking it sent only updates this sample book." : "Live draft until you approve it. DockClock will not send it.") + "</p>";
    html += "</div>";
    return html;
  }

  function reminderCopy(claim) {
    var now = Date.now();
    var info = reminderInfo(claim, now);
    if (!info) return "";
    if (claim.followUpSnoozeUntil && new Date(claim.followUpSnoozeUntil).getTime() > now) {
      return "Reminder snoozed until " + formatWhen(claim.followUpSnoozeUntil) + ".";
    }
    if (info.active) {
      return info.kind === "sent"
        ? "Follow-up reminder: marked sent and still waiting on an acknowledgement. DockClock does not email the broker."
        : "Follow-up reminder: acknowledged, and no payment is recorded. DockClock does not email the broker.";
    }
    return "Follow-up reminder starts " + formatWhen(new Date(info.due).toISOString()) + ".";
  }

  function renderClaims(id) {
    var counts = { all: db.claims.length };
    Object.keys(STATUS_META).forEach(function (status) {
      counts[status] = db.claims.filter(function (c) { return c.status === status; }).length;
    });
    var filters = [["all", "All"], ["drafted", "Drafted"], ["sent", "Sent"], ["acknowledged", "Acknowledged"], ["paid", "Paid"], ["disputed", "Disputed"], ["short_paid", "Short-paid"]];
    var html = '<div class="claims-layout' + (id ? " has-detail" : "") + '"><div class="claim-list">';
    html += '<label for="claim-search">Search claims</label><input id="claim-search" type="search" value="' + esc(ui.claimQuery) + '" placeholder="Load, driver, broker, facility">';
    html += '<div class="filters" role="toolbar" aria-label="Filter by status">';
    filters.forEach(function (pair) {
      var on = ui.claimFilter === pair[0];
      html += '<button type="button" class="chip-btn' + (on ? " is-on" : "") + '" aria-pressed="' + (on ? "true" : "false") + '" data-action="filter-claims" data-filter="' + pair[0] + '">' + esc(pair[1]) + ' <span class="count">' + counts[pair[0]] + "</span></button>";
    });
    html += "</div>";
    html += '<p class="rule">Reminders: ' + REMIND_SENT_DAYS + " days after sent with no acknowledgement, " + REMIND_ACK_DAYS + " days after acknowledgement with no payment.</p>";
    var list = visibleClaims();
    if (!list.length) html += '<p class="empty">No claims match that filter.</p>';
    list.forEach(function (c) {
      var meta = STATUS_META[c.status];
      var info = reminderInfo(c, Date.now());
      var selected = c.id === id;
      html += '<a class="claim-link' + (selected ? " is-selected" : "") + '" href="#claims/' + esc(c.id) + '"' + (selected ? ' aria-current="true"' : "") + ">";
      html += '<div class="row"><span>' + chip(meta[0], meta[1]) + "</span><strong>" + esc(money(claimAmount(c))) + "</strong></div>";
      html += "<strong>" + esc(c.loadNumber) + "</strong>";
      html += '<p class="meta">' + esc(TYPE_LABEL[c.type]) + " · " + esc(getBroker(c.brokerId).name) + "<br>" + esc(getFacility(c.facilityId).name) + "</p>";
      if (info && info.active) html += chip("Follow up", "warn");
      html += "</a>";
    });
    html += "</div>";
    html += renderClaimDetail(id ? findClaim(id) : null);
    if (!id) {
      html = html.replace(renderClaimDetail(null), '<div class="panel"><p class="empty">Select a claim to see the timeline, the rate-confirmation terms, the amount, and the draft email.</p></div>');
    }
    html += "</div>";
    return html;
  }

  function renderScorecards() {
    var facilities = facilityRows();
    var brokers = brokerRows();
    var html = '<section class="panel"><h2>Facilities</h2><p class="rule">Ranked by average minutes past free time. Dwell uses detention claims, plus any check-out you logged that did not open a claim. Dollars include every accessorial at that dock. Fictional sample book.</p>';
    html += '<div class="table-wrap"><table><caption class="sr-only">Facilities ranked by average time past free time</caption><thead><tr>';
    ["Facility", "Loads", "Avg dwell", "Avg past free", "Detention hits", "Claimed", "Recovered"].forEach(function (h, i) {
      html += '<th scope="col"' + (i ? ' class="num"' : "") + ">" + esc(h) + "</th>";
    });
    html += "</tr></thead><tbody>";
    facilities.forEach(function (row) {
      html += "<tr><td>" + esc(row.f.name) + "<br><span class=\"meta\">" + esc(row.f.city) + ", " + esc(row.f.state) + " · " + esc(row.f.kind) + "</span></td>";
      html += '<td class="num">' + row.loads + "</td>";
      html += '<td class="num">' + esc(formatHours(row.avgDwell)) + "</td>";
      html += '<td class="num">' + esc(formatHours(row.avgPast)) + "</td>";
      html += '<td class="num">' + row.hits + "</td>";
      html += '<td class="num">' + esc(money(row.billed)) + "</td>";
      html += '<td class="num">' + esc(money(row.recovered)) + "</td></tr>";
    });
    html += "</tbody></table></div></section>";
    html += '<section class="panel"><h2>Brokers</h2><p class="rule">Lowest recovery first. Recovery is dollars marked paid divided by dollars on claims that have been marked sent or later. Drafts stay out of the pay rate until you send them.</p>';
    html += '<div class="table-wrap"><table><caption class="sr-only">Brokers ranked by share of billed dollars marked paid</caption><thead><tr>';
    ["Broker", "Filed", "Drafts", "Billed", "Recovered", "Recovery", "Short-pays", "Disputes", "Avg days to pay"].forEach(function (h, i) {
      html += '<th scope="col"' + (i ? ' class="num"' : "") + ">" + esc(h) + "</th>";
    });
    html += "</tr></thead><tbody>";
    brokers.forEach(function (row) {
      var pct = row.rate == null ? 0 : Math.max(0, Math.min(100, row.rate * 100));
      html += "<tr><td>" + esc(row.b.name) + "<br><span class=\"meta\">" + esc(row.b.desk) + "</span></td>";
      html += '<td class="num">' + row.filed + "</td>";
      html += '<td class="num">' + row.drafts + "</td>";
      html += '<td class="num">' + esc(money(row.billed)) + "</td>";
      html += '<td class="num">' + esc(money(row.recovered)) + "</td>";
      html += '<td class="num">' + esc(formatPct(row.rate)) + '<span class="mini-bar" aria-hidden="true"><span style="width:' + pct.toFixed(1) + '%"></span></span></td>';
      html += '<td class="num">' + row.shorts + "</td>";
      html += '<td class="num">' + row.disputes + "</td>";
      html += '<td class="num">' + esc(formatDays(row.avgPay)) + "</td></tr>";
    });
    html += "</tbody></table></div></section>";
    return html;
  }

  function parserDiffs(rc) {
    var parsed = parseRateCon(rc.sourceText || "");
    var fields = ["freeHours", "hourlyRate", "noticeMinutes", "cap", "layover", "lumperLimit", "tonu"];
    return fields.filter(function (f) { return !sameNum(rc[f], parsed[f]); });
  }

  function renderParseResult() {
    var parsed = ui.parseResult;
    if (!parsed) return '<p class="empty">Paste rate-confirmation text, or load a sample. Nothing is sent anywhere.</p>';
    var rows = [
      ["Free time", parsed.freeHours == null ? "—" : trimNum(parsed.freeHours) + " h"],
      ["Hourly rate", parsed.hourlyRate == null ? "—" : money(parsed.hourlyRate)],
      ["Notice window", parsed.noticeMinutes == null ? "—" : parsed.noticeMinutes + " min"],
      ["Cap", parsed.cap == null ? "—" : money(parsed.cap)],
      ["Layover", parsed.layover == null ? "—" : money(parsed.layover)],
      ["Lumper limit", parsed.lumperLimit == null ? "—" : money(parsed.lumperLimit)],
      ["TONU", parsed.tonu == null ? "—" : money(parsed.tonu)]
    ];
    var html = '<dl class="math">';
    rows.forEach(function (row) { html += "<div><dt>" + esc(row[0]) + "</dt><dd>" + esc(row[1]) + "</dd></div>"; });
    html += "</dl>";
    if (parsed.notes.length) {
      html += "<ul>";
      parsed.notes.forEach(function (note) { html += "<li>" + esc(note) + "</li>"; });
      html += "</ul>";
    }
    var keys = Object.keys(parsed.excerpts);
    if (keys.length) {
      html += "<details><summary>Lines that matched</summary><ul>";
      keys.forEach(function (key) { html += "<li><strong>" + esc(key) + ".</strong> " + esc(parsed.excerpts[key]) + "</li>"; });
      html += "</ul></details>";
    }
    return html;
  }

  function renderRateCons() {
    var html = '<section class="panel"><h2>Demo parser</h2>';
    html += '<p class="rule">Demo parser — rules, not a live model. It does not read PDFs or photos. Paste the rate-confirmation text. ' + esc(BILLING_RULE) + "</p>";
    html += '<div class="sample-row">';
    db.rateCons.forEach(function (rc) {
      html += '<button type="button" class="btn btn-ghost" data-action="use-sample" data-sample="' + esc(rc.id) + '">' + esc(rc.name) + "</button>";
    });
    html += '<button type="button" class="btn btn-ghost" data-action="use-sample" data-sample="vague">Vague sample</button></div>';
    if (ui.parseError) html += '<p class="field-error" role="alert">' + esc(ui.parseError) + "</p>";
    html += '<form id="parser-form">';
    html += '<label for="ratecon-text">Rate confirmation text</label>';
    html += '<textarea id="ratecon-text" name="text">' + esc(ui.parseText) + "</textarea>";
    html += '<div class="sample-row"><button class="btn btn-primary" type="submit">Parse text</button></div>';
    html += '<div id="parse-out">' + renderParseResult() + "</div>";
    html += '<label for="ratecon-name">Name to save in this browser</label>';
    html += '<input id="ratecon-name" type="text" maxlength="80" value="' + esc(ui.rateconName) + '">';
    html += '<div class="sample-row"><button type="button" class="btn btn-ghost" data-action="save-ratecon">Save to library</button></div>';
    html += "</form></section>";
    html += '<section class="panel"><h2>Library</h2><div class="library">';
    db.rateCons.forEach(function (rc) {
      var diffs = parserDiffs(rc);
      html += '<article class="lib-card"><div class="chips">' + chip(rc.userAdded ? "Added in this browser" : "Sample", rc.userAdded ? "info" : "neutral") + "</div>";
      html += "<h3>" + esc(rc.name) + "</h3><p>" + esc(rc.summary) + "</p>";
      html += "<p class=\"rule\">" + (diffs.length ? "Demo parser now differs on " + esc(diffs.join(", ")) + "." : "Demo parser agrees with the saved fields.") + "</p>";
      html += "<details><summary>Source text</summary><pre class=\"email\">" + esc(rc.sourceText || "") + "</pre></details>";
      html += '<div class="sample-row"><button type="button" class="btn btn-ghost" data-action="use-sample" data-sample="' + esc(rc.id) + '">Load into parser</button>';
      if (rc.userAdded) html += actionBtn("open-delete-ratecon", rc.id, "Delete", "btn-ghost");
      html += "</div></article>";
    });
    html += "</div></section>";
    return html;
  }

  var COPY = {
    dashboard: ["Dashboard", "Recovered dollars, unbilled drafts, and what the sample book still has open."],
    stops: ["Live stops", "Free-time clocks for trucks still at the dock. Check-ins are simulated. Alerts start 30 minutes before free time ends."],
    claims: ["Claims", "Drafted, sent, acknowledged, then paid, disputed, or short-paid. TONU means truck ordered not used."],
    scorecards: ["Facilities and brokers", "Who holds the truck, and who pays. Computed from the fictional sample book in this browser."],
    ratecons: ["Rate confirmations", "A rules parser reads free time, rate, notice, cap, layover, lumper, and TONU. It is labeled as a demo."]
  };

  function renderChrome() {
    var current = route();
    document.querySelectorAll("[data-nav]").forEach(function (link) {
      var on = link.getAttribute("data-nav") === current.page;
      link.classList.toggle("is-current", on);
      if (on) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
    var now = Date.now();
    var alerts = db.stops.filter(function (s) { return needsDispatcher(s, now); }).length;
    var reminders = db.claims.filter(function (c) {
      var info = reminderInfo(c, now);
      return info && info.active;
    }).length;
    setBadge("badge-stops", alerts, "need a dispatcher");
    setBadge("badge-claims", reminders, "follow-ups");
    var copy = COPY[current.page];
    var title = copy[0];
    var sub = copy[1];
    if (current.page === "claims" && current.id) {
      var claim = findClaim(current.id);
      if (claim) title = claim.loadNumber;
    }
    document.getElementById("page-title").textContent = title;
    document.getElementById("page-sub").textContent = sub;
    document.title = title + " · DockClock";
  }

  function setBadge(id, n, noun) {
    var el = document.getElementById(id);
    if (!el) return;
    el.hidden = n <= 0;
    el.textContent = String(n);
    el.setAttribute("aria-label", n + " " + noun);
  }

  function tickContent() {
    var now = Date.now();
    document.querySelectorAll("[data-desk-clock]").forEach(function (el) {
      el.textContent = formatWhen(new Date(now).toISOString());
    });
    document.querySelectorAll("[data-countdown]").forEach(function (el) {
      el.textContent = countdownText(el.getAttribute("data-checkin"), el.getAttribute("data-free"), now);
    });
    document.querySelectorAll("[data-accrual]").forEach(function (el) {
      var cap = el.getAttribute("data-cap");
      var math = computeDetention(el.getAttribute("data-checkin"), new Date(now).toISOString(), {
        freeHours: Number(el.getAttribute("data-free")),
        hourlyRate: Number(el.getAttribute("data-rate")),
        cap: cap === "" || cap == null ? null : Number(cap)
      });
      el.textContent = money(math.amount);
    });
    document.querySelectorAll("[data-notice-left]").forEach(function (el) {
      var noticeRaw = el.getAttribute("data-notice");
      var sentAt = el.getAttribute("data-sent-at");
      el.textContent = noticeWindowText({
        checkIn: el.getAttribute("data-checkin"),
        noticeSentAt: el.getAttribute("data-sent") === "yes" ? (sentAt || new Date(now).toISOString()) : null
      }, {
        freeHours: Number(el.getAttribute("data-free")),
        noticeMinutes: noticeRaw === "" ? null : Number(noticeRaw)
      }, now);
    });
    document.querySelectorAll("[data-live-accrual]").forEach(function (el) {
      el.textContent = money(liveAccrualTotal(now));
    });
  }

  function phaseSignature() {
    if (!db) return "";
    return db.stops.filter(function (s) { return !s.checkOut; }).map(function (s) {
      var rc = getRateCon(s.rateConId);
      if (!rc) return s.id;
      var phase = stopPhase(s, rc, Date.now());
      return s.id + phase.phase + phase.notice;
    }).join("|");
  }

  function render(opts) {
    opts = opts || {};
    var active = document.activeElement;
    var activeId = active && active.id;
    var selStart = active && active.selectionStart;
    var current = route();
    var html = "";
    if (current.page === "dashboard") html = renderDashboard();
    else if (current.page === "stops") html = renderStops();
    else if (current.page === "claims") html = renderClaims(current.id);
    else if (current.page === "scorecards") html = renderScorecards();
    else html = renderRateCons();
    document.getElementById("main").innerHTML = html;
    renderChrome();
    lastSig = phaseSignature();
    tickContent();
    if (opts.fromRoute && !ui.modal) {
      var mainEl = document.getElementById("main");
      if (mainEl && mainEl.focus) mainEl.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    } else if (!ui.modal && activeId) {
      var el = document.getElementById(activeId);
      if (el) {
        el.focus();
        if (typeof selStart === "number" && el.setSelectionRange) {
          try { el.setSelectionRange(selStart, selStart); } catch (err) { /* number inputs */ }
        }
      }
    }
  }

  function tick() {
    if (!db) return;
    tickContent();
    var sig = phaseSignature();
    if (sig !== lastSig && !ui.modal) {
      lastSig = sig;
      render();
    }
  }

  function focusAction(action, id) {
    var el = document.querySelector('[data-action="' + action + '"][data-id="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]');
    if (el) el.focus();
  }

  function approveNotice(id) {
    var stop = findStop(id);
    if (!stop || stop.noticeSentAt) return;
    var when = new Date();
    var draft = buildNotice(stop, getBroker(stop.brokerId), getFacility(stop.facilityId), getRateCon(stop.rateConId), when, true);
    stop.noticeApprovedAt = when.toISOString();
    stop.noticeSubject = draft.subject;
    stop.noticeBody = draft.body;
    persist();
    render();
    focusAction("mark-notice-sent", id);
    toast("Notice approved for " + stop.loadNumber + ". DockClock did not send it. Mark it sent after you notify the broker yourself.");
  }

  function markNoticeSent(id) {
    var stop = findStop(id);
    if (!stop) return;
    if (!stop.noticeApprovedAt) {
      toast("Approve the notice before you record it as sent.");
      return;
    }
    if (!stop.noticeSubject) {
      var draft = buildNotice(stop, getBroker(stop.brokerId), getFacility(stop.facilityId), getRateCon(stop.rateConId), new Date(stop.noticeApprovedAt), true);
      stop.noticeSubject = draft.subject;
      stop.noticeBody = draft.body;
    }
    stop.noticeSentAt = new Date().toISOString();
    persist();
    render();
    toast("Notice marked sent for " + stop.loadNumber + ". Nothing was emailed.");
  }

  function openCheckout(id) {
    var stop = findStop(id);
    var rc = stop && getRateCon(stop.rateConId);
    if (!stop || !rc) return;
    if (rc.freeHours == null || rc.hourlyRate == null) {
      toast("This rate confirmation is missing free time or an hourly rate, so detention math cannot run.");
      return;
    }
    var when = new Date().toISOString();
    var math = computeDetention(stop.checkIn, when, snapshotTerms(rc));
    var body = "<p>" + esc(stop.driverName) + " at " + esc(getFacility(stop.facilityId).name) + ".</p>";
    body += "<p>Dwell " + esc(formatHM(math.dwellMin)) + " · free time " + esc(formatHM(math.freeMin)) + " · billable " + esc(formatHM(math.billableMin)) + ".</p>";
    body += "<p class=\"formula\">" + esc(math.amount === 0 ? "Inside free time. No detention claim will be opened." : formatHM(math.billableMin) + " × " + money(math.rate) + "/hr = " + money(math.amount) + (math.capped ? " after the cap." : ".")) + "</p>";
    body += "<p>Checking out records the time in this sample book. A claim email still needs a person’s approval. DockClock does not send it.</p>";
    openModal({
      title: "Check out " + stop.loadNumber,
      confirmLabel: "Check out",
      body: body,
      onSubmit: function () {
        var at = new Date().toISOString();
        stop.checkOut = at;
        var fresh = computeDetention(stop.checkIn, at, snapshotTerms(rc));
        var claim = null;
        if (fresh.amount > 0) {
          claim = blankClaim();
          claim.id = nextId("clm");
          claim.type = "detention";
          claim.status = "drafted";
          claim.loadNumber = stop.loadNumber;
          claim.driverName = stop.driverName;
          claim.truck = stop.truck;
          claim.brokerId = stop.brokerId;
          claim.facilityId = stop.facilityId;
          claim.rateConId = stop.rateConId;
          claim.stopId = stop.id;
          claim.checkIn = stop.checkIn;
          claim.checkOut = at;
          claim.terms = snapshotTerms(rc);
          claim.noticeSentAt = stop.noticeSentAt;
          claim.createdAt = at;
          db.claims.unshift(claim);
        }
        ui.returnFocus = null;
        closeModal();
        persist();
        if (claim) {
          toast("Claim drafted for " + stop.loadNumber + " at " + money(fresh.amount) + ". It stays unbilled until you mark the email sent.");
          go("#claims/" + claim.id);
        } else {
          toast(stop.loadNumber + " checked out inside free time. No claim opened.");
          render();
        }
      }
    });
  }

  function submitCheckin(form) {
    var data = {};
    new FormData(form).forEach(function (value, key) { data[key] = String(value); });
    ui.checkin = data;
    var errors = [];
    if (!/^RM-\d{3,6}$/.test(data.load || "")) errors.push("Use a load number like RM-4501.");
    if (DRIVERS.indexOf(data.driver) === -1) errors.push("Choose a driver.");
    if (!/^[A-Za-z0-9][A-Za-z0-9 -]{0,19}$/.test(data.truck || "")) errors.push("Enter a truck name up to 20 characters.");
    if (!getFacility(data.facility).city && data.facility !== getFacility(data.facility).id) errors.push("Choose a facility.");
    if (!byId(db.facilities, data.facility)) errors.push("Choose a facility.");
    if (!byId(db.brokers, data.broker)) errors.push("Choose a broker.");
    var rc = getRateCon(data.ratecon);
    if (!rc) errors.push("Choose a rate confirmation.");
    else if (rc.freeHours == null || rc.hourlyRate == null) errors.push("That rate confirmation needs free time and an hourly rate before a clock can run.");
    var duplicate = db.stops.concat(db.claims).some(function (item) { return item.loadNumber === (data.load || ""); });
    if (duplicate) errors.push("That load number is already in the sample book.");
    if (errors.length) {
      ui.checkinError = errors[0];
      render();
      var errEl = document.getElementById("checkin-error");
      if (errEl) errEl.focus();
      return;
    }
    db.stops.unshift({
      id: nextId("stp"),
      loadNumber: String(data.load || "").trim(),
      driverName: data.driver,
      truck: String(data.truck || "").trim(),
      brokerId: data.broker,
      facilityId: data.facility,
      rateConId: data.ratecon,
      checkIn: new Date().toISOString(),
      checkOut: null,
      noticeApprovedAt: null,
      noticeSentAt: null,
      noticeSubject: null,
      noticeBody: null
    });
    ui.checkin.load = null;
    ui.checkinError = "";
    persist();
    toast("Check-in logged for " + String(data.load || "").trim() + ". Free time is running. This demo did not read an ELD.");
    render();
  }

  function approveClaim(id) {
    var claim = findClaim(id);
    if (!claim || claim.status !== "drafted") return;
    var when = new Date();
    claim.approvedAt = when.toISOString();
    var email = buildClaimEmail(claim, getBroker(claim.brokerId), getFacility(claim.facilityId));
    claim.emailSubject = email.subject;
    claim.emailBody = email.body;
    persist();
    render();
    focusAction("mark-sent", id);
    toast("Draft approved for " + claim.loadNumber + ". DockClock did not send it.");
  }

  function markSent(id) {
    var claim = findClaim(id);
    if (!claim || claim.status !== "drafted") return;
    if (!claim.approvedAt) {
      toast("Approve the draft before you mark it sent.");
      return;
    }
    claim.status = "sent";
    claim.sentAt = new Date().toISOString();
    persist();
    render();
    toast(claim.loadNumber + " marked sent. Nothing was emailed. A follow-up reminder appears after " + REMIND_SENT_DAYS + " days if it is still unacknowledged.");
  }

  function markAck(id) {
    var claim = findClaim(id);
    if (!claim) return;
    if (claim.status !== "sent" && claim.status !== "disputed") return;
    claim.status = "acknowledged";
    claim.acknowledgedAt = new Date().toISOString();
    persist();
    render();
    toast(claim.loadNumber + " marked acknowledged.");
  }

  function openPaid(id) {
    var claim = findClaim(id);
    if (!claim) return;
    var amount = claimAmount(claim);
    openModal({
      title: "Mark " + claim.loadNumber + " paid",
      confirmLabel: "Mark paid",
      body: "<p>Record " + esc(money(amount)) + " as paid in full in this sample book. DockClock does not collect it.</p>",
      onSubmit: function () {
        claim.status = "paid";
        claim.paidAt = new Date().toISOString();
        claim.paidAmount = amount;
        ui.returnFocus = null;
        closeModal();
        persist();
        render();
        toast(claim.loadNumber + " marked paid at " + money(amount) + ".");
      }
    });
  }

  function openShort(id) {
    var claim = findClaim(id);
    if (!claim) return;
    var amount = claimAmount(claim);
    openModal({
      title: "Mark " + claim.loadNumber + " short-paid",
      confirmLabel: "Mark short-paid",
      body: '<label for="short-amount">Amount received</label><input id="short-amount" type="number" inputmode="decimal" min="0.01" step="0.01" required><p class="hint">Billed ' + esc(money(amount)) + ". The unpaid gap stays in left on the table.</p>",
      onSubmit: function () {
        var n = Number(document.getElementById("short-amount").value);
        if (!Number.isFinite(n) || n <= 0) {
          modalError("Enter an amount received greater than zero.");
          return;
        }
        if (n >= amount - 0.001) {
          modalError("That covers the claim. Mark it paid instead.");
          return;
        }
        claim.status = "short_paid";
        claim.shortPaidAt = new Date().toISOString();
        claim.paidAmount = roundMoney(n);
        ui.returnFocus = null;
        closeModal();
        persist();
        render();
        toast(claim.loadNumber + " marked short-paid. Received " + money(n) + " of " + money(amount) + ".");
      }
    });
  }

  function openDispute(id) {
    var claim = findClaim(id);
    if (!claim) return;
    openModal({
      title: "Mark " + claim.loadNumber + " disputed",
      confirmLabel: "Mark disputed",
      body: '<label for="dispute-note">What did the broker say?</label><textarea id="dispute-note" required></textarea>',
      onSubmit: function () {
        var note = document.getElementById("dispute-note").value.replace(/\s+/g, " ").trim();
        if (note.length < 3) {
          modalError("Add a short note about the dispute.");
          return;
        }
        claim.status = "disputed";
        claim.disputedAt = new Date().toISOString();
        claim.disputeNote = note;
        ui.returnFocus = null;
        closeModal();
        persist();
        render();
        toast(claim.loadNumber + " marked disputed.");
      }
    });
  }

  function snooze(id) {
    var claim = findClaim(id);
    if (!claim) return;
    claim.followUpSnoozeUntil = new Date(Date.now() + 2 * 86400000).toISOString();
    persist();
    render();
    toast("Reminder snoozed for 2 days in this sample book.");
  }

  function useSample(id) {
    if (id === "vague") ui.parseText = VAGUE_SAMPLE;
    else {
      var rc = getRateCon(id);
      ui.parseText = rc ? rc.sourceText : "";
    }
    ui.parseResult = parseRateCon(ui.parseText);
    ui.parseError = "";
    render();
    var box = document.getElementById("ratecon-text");
    if (box) box.focus();
  }

  function runParse() {
    var box = document.getElementById("ratecon-text");
    if (box) ui.parseText = box.value;
    ui.parseResult = parseRateCon(ui.parseText);
    ui.parseError = "";
    render();
  }

  function saveRateCon() {
    var box = document.getElementById("ratecon-text");
    var nameEl = document.getElementById("ratecon-name");
    if (box) ui.parseText = box.value;
    if (nameEl) ui.rateconName = nameEl.value;
    var parsed = parseRateCon(ui.parseText);
    ui.parseResult = parsed;
    var any = [parsed.freeHours, parsed.hourlyRate, parsed.noticeMinutes, parsed.cap, parsed.layover, parsed.lumperLimit, parsed.tonu].some(function (v) { return v != null; });
    if (!any) {
      ui.parseError = "Nothing to save. The demo parser did not find terms in that text.";
      render();
      return;
    }
    var name = ui.rateconName.replace(/\s+/g, " ").trim();
    if (name.length < 2) {
      ui.parseError = "Name the rate confirmation before you save it.";
      render();
      return;
    }
    var rc = {
      id: nextId("rc"),
      brokerId: null,
      name: name,
      sourceText: ui.parseText,
      userAdded: true,
      freeHours: parsed.freeHours,
      hourlyRate: parsed.hourlyRate,
      noticeMinutes: parsed.noticeMinutes,
      cap: parsed.cap,
      layover: parsed.layover,
      lumperLimit: parsed.lumperLimit,
      tonu: parsed.tonu,
      summary: ""
    };
    rc.summary = summarize(rc);
    db.rateCons.push(rc);
    ui.rateconName = "";
    ui.parseError = "";
    persist();
    render();
    toast("Saved “" + name + "” in this browser.");
  }

  function openDeleteRateCon(id) {
    var rc = getRateCon(id);
    if (!rc || !rc.userAdded) return;
    var used = db.stops.some(function (s) { return s.rateConId === id; });
    if (used) {
      toast("A stop still points at this rate confirmation.");
      return;
    }
    openModal({
      title: "Delete rate confirmation",
      confirmLabel: "Delete",
      body: "<p>Remove “" + esc(rc.name) + "” from this browser. Sample rate confirmations stay.</p>",
      onSubmit: function () {
        db.rateCons = db.rateCons.filter(function (item) { return item.id !== id; });
        ui.returnFocus = null;
        closeModal();
        persist();
        render();
        toast("Rate confirmation deleted from this browser.");
      }
    });
  }

  function openReset() {
    openModal({
      title: "Reset sample data",
      confirmLabel: "Reset sample data",
      body: "<p>Replace the book in this browser with the original fictional sample. Approvals, check-ins, claim status, and rate confirmations you added will be discarded.</p>",
      onSubmit: function () {
        db = buildSeed(Date.now());
        ui.parseText = "";
        ui.parseResult = null;
        ui.parseError = "";
        ui.rateconName = "";
        ui.claimQuery = "";
        ui.claimFilter = "all";
        ui.checkin = {};
        ui.checkinError = "";
        ui.returnFocus = null;
        closeModal();
        persist();
        toast("Sample data restored in this browser.");
        go("#dashboard");
      }
    });
  }

  function onClick(event) {
    var btn = event.target.closest("[data-action]");
    if (!btn) return;
    var action = btn.getAttribute("data-action");
    var id = btn.getAttribute("data-id");
    if (btn.getAttribute("aria-disabled") === "true") {
      event.preventDefault();
      toast(btn.getAttribute("data-disabled-reason") || "That action is not available yet.");
      return;
    }
    if (action === "close-modal") { closeModal(); return; }
    if (action === "open-reset") openReset();
    else if (action === "approve-notice") approveNotice(id);
    else if (action === "mark-notice-sent") markNoticeSent(id);
    else if (action === "open-checkout") openCheckout(id);
    else if (action === "filter-claims") {
      ui.claimFilter = btn.getAttribute("data-filter") || "all";
      render();
    } else if (action === "approve-claim") approveClaim(id);
    else if (action === "mark-sent") markSent(id);
    else if (action === "mark-ack") markAck(id);
    else if (action === "open-paid") openPaid(id);
    else if (action === "open-short") openShort(id);
    else if (action === "open-dispute") openDispute(id);
    else if (action === "snooze") snooze(id);
    else if (action === "use-sample") useSample(btn.getAttribute("data-sample"));
    else if (action === "save-ratecon") saveRateCon();
    else if (action === "open-delete-ratecon") openDeleteRateCon(id);
  }

  function onSubmit(event) {
    if (event.target.id === "checkin-form") {
      event.preventDefault();
      submitCheckin(event.target);
    } else if (event.target.id === "parser-form") {
      event.preventDefault();
      runParse();
    } else if (event.target.id === "modal-form") {
      event.preventDefault();
      if (ui.modal && ui.modal.onSubmit) ui.modal.onSubmit();
    }
  }

  function onInput(event) {
    var t = event.target;
    if (t.id === "claim-search") {
      ui.claimQuery = t.value;
      render();
      return;
    }
    if (t.id === "ratecon-text") { ui.parseText = t.value; return; }
    if (t.id === "ratecon-name") { ui.rateconName = t.value; return; }
    if (t.form && t.form.id === "checkin-form") {
      var data = {};
      new FormData(t.form).forEach(function (value, key) { data[key] = String(value); });
      ui.checkin = data;
    }
  }

  function onChange(event) {
    if (event.target.id !== "checkin-broker") return;
    var brokerId = event.target.value;
    var match = db.rateCons.filter(function (r) { return r.brokerId === brokerId; })[0];
    if (!match) return;
    var sel = document.getElementById("checkin-ratecon");
    if (sel) sel.value = match.id;
    ui.checkin.broker = brokerId;
    ui.checkin.ratecon = match.id;
  }

  function onKey(event) {
    if (event.key === "Escape" && ui.modal) {
      event.preventDefault();
      closeModal();
      return;
    }
    if (event.key !== "Tab" || !ui.modal) return;
    var card = document.querySelector(".modal-card");
    if (!card) return;
    var items = Array.prototype.filter.call(card.querySelectorAll("a, button, input, textarea, select"), function (el) {
      return !el.disabled && el.getAttribute("aria-disabled") !== "true";
    });
    if (!items.length) return;
    var first = items[0];
    var last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function boot() {
    db = loadDb();
    document.body.addEventListener("click", onClick);
    document.body.addEventListener("submit", onSubmit);
    document.body.addEventListener("input", onInput);
    document.body.addEventListener("change", onChange);
    document.addEventListener("keydown", onKey);
    var root = document.getElementById("modal-root");
    root.addEventListener("click", function (event) {
      if (event.target.classList.contains("modal-back")) closeModal();
    });
    window.addEventListener("hashchange", function () { render({ fromRoute: true }); });
    persist();
    if (!location.hash) location.hash = "#dashboard";
    render({ fromRoute: true });
    setInterval(tick, 1000);
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
    else boot();
  }

  var api = {
    parseRateCon: parseRateCon,
    computeDetention: computeDetention,
    buildSeed: buildSeed,
    claimAmount: claimAmount,
    books: books,
    recoveredOf: recoveredOf,
    isNoticeLate: isNoticeLate,
    reminderInfo: reminderInfo,
    stopPhase: stopPhase
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
