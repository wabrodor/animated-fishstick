FROM python:3.10-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    OMP_NUM_THREADS=2

RUN apt-get update && apt-get install -y --no-install-recommends \
    libgomp1 libgl1 libglib2.0-0 libsm6 libxext6 gosu \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
RUN useradd --create-home --uid 10001 ocr
ENV HOME=/home/ocr
COPY requirements.txt ./requirements.txt
RUN python -m pip install --upgrade pip && pip install -r requirements.txt
COPY main.py ./main.py
RUN chown -R ocr:ocr /app /home/ocr

EXPOSE 8080
CMD ["sh", "-c", "mkdir -p /home/ocr/.paddleocr && chown -R ocr:ocr /home/ocr/.paddleocr && exec gosu ocr uvicorn main:app --host 0.0.0.0 --port 8080 --workers 1"]
