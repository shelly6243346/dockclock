(function () {
  "use strict";

  var KEY = "dockclock.waitlist.v1";
  var FLEETS = {
    "1": "1 truck",
    "2-5": "2–5 trucks",
    "6-15": "6–15 trucks",
    "16-50": "16–50 trucks",
    "51+": "51 or more trucks"
  };
  var ROLES = {
    owner: "Owner-operator",
    dispatcher: "Dispatcher",
    "back-office": "Back office",
    manager: "Fleet manager",
    other: "Other"
  };

  var form = document.getElementById("waitlist-form");
  if (!form) return;

  var errorsEl = document.getElementById("form-errors");
  var wrap = document.getElementById("waitlist-form-wrap");
  var done = document.getElementById("waitlist-done");
  var doneText = document.getElementById("waitlist-done-text");
  var savedBox = document.getElementById("waitlist-saved");
  var savedList = document.getElementById("waitlist-saved-list");
  var clearBtn = document.getElementById("waitlist-clear");
  var anotherBtn = document.getElementById("waitlist-another");

  function readEntries() {
    try {
      var raw = localStorage.getItem(KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      return [];
    }
  }

  function writeEntries(entries) {
    localStorage.setItem(KEY, JSON.stringify(entries));
  }

  function setFieldError(id, message) {
    var input = document.getElementById(id);
    var err = document.getElementById(id + "-error");
    if (!input || !err) return;
    if (message) {
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", id + "-error");
      err.textContent = message;
    } else {
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
      err.textContent = "";
    }
  }

  function renderSaved() {
    var entries = readEntries();
    savedList.replaceChildren();
    if (!entries.length) {
      savedBox.hidden = true;
      return;
    }
    savedBox.hidden = false;
    entries.forEach(function (entry) {
      var li = document.createElement("li");
      li.textContent = entry.name + " · " + entry.email + " · " + entry.fleetLabel + " · " + entry.roleLabel;
      savedList.appendChild(li);
    });
    clearBtn.dataset.armed = "no";
    clearBtn.textContent = "Delete waitlist entries in this browser";
  }

  function showForm() {
    done.hidden = true;
    wrap.hidden = false;
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    var name = form.name.value.replace(/\s+/g, " ").trim();
    var email = form.email.value.trim();
    var fleet = form.fleet.value;
    var role = form.role.value;
    var problems = [];

    if (name.length < 2) problems.push({ id: "name", msg: "Enter your name." });
    else setFieldError("name", "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) {
      problems.push({ id: "email", msg: "Enter a valid email address." });
    } else setFieldError("email", "");
    if (!FLEETS[fleet]) problems.push({ id: "fleet", msg: "Choose a fleet size." });
    else setFieldError("fleet", "");
    if (!ROLES[role]) problems.push({ id: "role", msg: "Choose your role." });
    else setFieldError("role", "");

    problems.forEach(function (item) { setFieldError(item.id, item.msg); });

    if (problems.length) {
      errorsEl.innerHTML = problems.map(function (item) {
        return '<a href="#' + item.id + '">' + item.msg + "</a>";
      }).join("");
      var first = document.getElementById(problems[0].id);
      if (first) first.focus();
      return;
    }

    var entries;
    try {
      entries = readEntries();
    } catch (err) {
      entries = [];
    }
    var exists = entries.some(function (entry) {
      return String(entry.email).toLowerCase() === email.toLowerCase();
    });
    if (exists) {
      errorsEl.textContent = "That email is already on the waitlist in this browser.";
      document.getElementById("email").focus();
      return;
    }

    entries.push({
      name: name,
      email: email,
      fleetSize: fleet,
      fleetLabel: FLEETS[fleet],
      role: role,
      roleLabel: ROLES[role],
      savedAt: new Date().toISOString()
    });

    try {
      writeEntries(entries);
    } catch (err) {
      errorsEl.textContent = "This browser blocked local storage, so the entry could not be saved.";
      return;
    }

    errorsEl.textContent = "";
    ["name", "email", "fleet", "role"].forEach(function (id) { setFieldError(id, ""); });
    form.reset();
    wrap.hidden = true;
    done.hidden = false;
    doneText.textContent = name + ", " + email + " is saved in this browser only. Nothing was sent to a server.";
    var heading = document.getElementById("waitlist-confirm-title");
    if (heading) heading.focus();
    renderSaved();
  });

  anotherBtn.addEventListener("click", function () {
    showForm();
    document.getElementById("name").focus();
  });

  clearBtn.addEventListener("click", function () {
    if (clearBtn.dataset.armed !== "yes") {
      clearBtn.dataset.armed = "yes";
      clearBtn.textContent = "Confirm delete";
      return;
    }
    try { localStorage.removeItem(KEY); } catch (err) { /* already gone */ }
    renderSaved();
    showForm();
    errorsEl.textContent = "Waitlist entries in this browser were deleted.";
  });

  renderSaved();
})();
