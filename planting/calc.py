"""All the calculations of the planting calculator. Runs both on the computer and in the browser."""
import platform

import numpy
import pandas
import shapely


def versions() -> dict[str, str]:
    return {
        "python": platform.python_version(),
        "shapely": shapely.__version__,
        "numpy": numpy.__version__,
        "pandas": pandas.__version__,
    }
