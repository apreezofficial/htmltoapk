const $ = (id) => document.getElementById(id);
const form = $("form"), input = $("file"), drop = $("drop"), submit = $("submit");
let file;

function choose(chosen) {
  file = chosen;
  $("file-label").textContent = file ? file.name : "Drop a .zip or .html, or click to choose";
  submit.disabled = !file;
}

input.addEventListener("change", () => choose(input.files[0]));
for (const type of ["dragover", "dragleave", "drop"]) {
  drop.addEventListener(type, (event) => {
    event.preventDefault();
    drop.classList.toggle("over", type === "dragover");
    if (type === "drop" && !submit.dataset.busy) choose(event.dataTransfer.files[0]);
  });
}

function show({ title, message = "", findings = [], sha256, download, contact }) {
  $("result").hidden = false;
  $("result-title").textContent = title;
  $("result-message").textContent = message;
  $("result-hash").hidden = !sha256;
  $("result-hash").textContent = sha256 ? `SHA-256 ${sha256}` : "";
  $("download").hidden = !download;
  if (download) $("download").href = download;
  $("contact").hidden = !contact;
  if (contact) $("contact").href = contact;
  // textContent only: file names and findings come from the uploaded project.
  $("findings").replaceChildren(...findings.map((f) => {
    const item = document.createElement("li");
    const tag = document.createElement("span");
    tag.className = `tag ${f.severity}`;
    tag.textContent = f.severity;
    const where = `${f.file}${f.line ? `:${f.line}` : ""}`;
    item.append(tag, `${f.title} (${where}). ${f.remediation}`);
    return item;
  }));
}

async function request(url, options) {
  const response = await fetch(url, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.message);
  return body;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!file) return;
  submit.disabled = true;
  submit.dataset.busy = "1";
  submit.textContent = "Building…";
  show({ title: "Uploading" });
  try {
    const query = new URLSearchParams({
      filename: file.name, name: $("name").value, packageId: $("package").value,
      internet: $("internet").checked ? "1" : "0",
    });
    const { id } = await request(`/api/builds?${query}`, {
      method: "POST", body: file, headers: { "X-Html2apk": "1", "Content-Type": "application/octet-stream" },
    });
    let job;
    while ((job = await request(`/api/builds/${id}`)).status === "building") {
      show({ title: "Building", message: `${job.step}…` });
      await new Promise((done) => setTimeout(done, 1000));
    }
    if (job.status === "done") {
      show({ ...job, title: "Your APK is ready", message: [job.message, ...job.warnings, "This is a debug build for testing."].join("\n"), download: `/api/builds/${id}/apk` });
    } else {
      show({ ...job, title: job.status === "blocked" ? "Build blocked" : "Build failed" });
    }
  } catch (error) {
    show({ title: "Could not build", message: error.message });
  } finally {
    delete submit.dataset.busy;
    submit.disabled = !file;
    submit.textContent = "Build APK";
  }
});

// The hero scene leans toward the pointer, unless reduced motion is on.
const hero = document.querySelector(".hero");
const still = matchMedia("(prefers-reduced-motion: reduce)");
function lean(x, y) {
  hero.style.setProperty("--px", x.toFixed(3));
  hero.style.setProperty("--py", y.toFixed(3));
}
hero.addEventListener("pointermove", (event) => {
  if (still.matches || event.pointerType === "touch") return;
  const box = hero.getBoundingClientRect();
  lean(((event.clientX - box.left) / box.width) * 2 - 1, ((event.clientY - box.top) / box.height) * 2 - 1);
});
hero.addEventListener("pointerleave", () => lean(0, 0));
