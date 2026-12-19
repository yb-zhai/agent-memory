"""nebula-memory Python SDK 打包元数据（零依赖，仅标准库）。"""
from setuptools import setup

setup(
    name="nebula-memory",
    version="2.11.7",  # 与仓库 package.json / nebula_memory.VERSION 对齐
    description="Zero-dependency Python client for dsh-nebula-memory (stdio + HTTP)",
    long_description=open("README.md", encoding="utf-8").read(),
    long_description_content_type="text/markdown",
    author="yb-zhai",
    url="https://github.com/yb-zhai/agent-memory",
    license="MIT",
    py_modules=["nebula_memory"],
    python_requires=">=3.8",
    install_requires=[],  # 硬约束：零运行时依赖
    classifiers=[
        "License :: OSI Approved :: MIT License",
        "Programming Language :: Python :: 3",
    ],
)
