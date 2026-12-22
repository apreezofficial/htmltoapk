const count = document.getElementById("count");
let value = Number(localStorage.getItem("count") || 0);
count.textContent = String(value);
document.getElementById("status").textContent = "JavaScript and local storage are working";
document.getElementById("add").addEventListener("click", () => {
  value += 1;
  count.textContent = String(value);
  localStorage.setItem("count", String(value));
});
