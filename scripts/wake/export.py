import sys, re, torch
src = open('train.py').read()
cls = src[src.index('class Head'):src.index('m = Head()')]
import torch.nn as nn
exec(cls)
m = Head(); m.load_state_dict(torch.load(sys.argv[1])); m.eval()
torch.onnx.export(m, torch.zeros(1, 16, 96), sys.argv[1].replace('.pt', '.onnx'), input_names=['input'], output_names=['output'], opset_version=13, dynamo=False, dynamic_axes={'input': {0: 'batch'}, 'output': {0: 'batch'}})
