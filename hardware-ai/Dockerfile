FROM python:3.14-slim AS runtime
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

FROM runtime AS search-dependencies
COPY requirements-search.txt .
RUN pip install --no-cache-dir torch==2.10.0+cpu --index-url https://download.pytorch.org/whl/cpu \
    && pip install --no-cache-dir -r requirements-search.txt
ENV HF_HOME=/opt/huggingface HF_HUB_DISABLE_TELEMETRY=1
RUN python -c "from huggingface_hub import snapshot_download; snapshot_download('sentence-transformers/all-MiniLM-L6-v2', revision='1110a243fdf4706b3f48f1d95db1a4f5529b4d41', allow_patterns=['*.json', 'vocab.txt', 'model.safetensors'])"
ENV HF_HUB_OFFLINE=1

FROM search-dependencies AS search
RUN groupadd --gid 10001 techops && useradd --uid 10001 --gid 10001 --create-home techops
ENV HOME=/home/techops PYTHONDONTWRITEBYTECODE=1
COPY hardware_ai ./hardware_ai
COPY data ./data
USER 10001:10001
CMD ["python", "-m", "uvicorn", "hardware_ai.api:create_app", "--factory", "--host", "0.0.0.0", "--port", "8080"]

FROM search AS rag
USER root
COPY requirements-rag.txt .
RUN pip install --no-cache-dir -r requirements-rag.txt
USER 10001:10001

FROM runtime AS catalogue
COPY hardware_ai ./hardware_ai
COPY data ./data
USER 10001:10001
CMD ["python", "-m", "uvicorn", "hardware_ai.api:create_app", "--factory", "--host", "0.0.0.0", "--port", "8080"]


FROM rag AS rag-test
USER root
COPY requirements-dev.txt .
RUN pip install --no-cache-dir -r requirements-dev.txt
USER 10001:10001
