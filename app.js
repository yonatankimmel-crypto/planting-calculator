const statusLine = document.getElementById("status");

async function startPython() {
  const pyodide = await loadPyodide();
  await pyodide.loadPackage(["shapely", "numpy", "pandas"]);
  const response = await fetch("planting/calc.py");
  if (!response.ok) throw new Error(`planting/calc.py: HTTP ${response.status}`);
  pyodide.FS.writeFile("calc.py", await response.text());
  return pyodide.pyimport("calc");
}

function showLoadError(error) {
  statusLine.textContent = "טעינת פייתון נכשלה. בדקו את החיבור לאינטרנט ורעננו את הדף.";
  console.error(error);
  throw error;
}

const calc = await startPython().catch(showLoadError);
const versions = calc.versions().toJs({ dict_converter: Object.fromEntries });
document.getElementById("versions").textContent = Object.entries(versions)
  .map(([name, version]) => `${name} ${version}`)
  .join(" · ");
statusLine.textContent = "פייתון מוכן.";
