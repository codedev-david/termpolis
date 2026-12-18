#!/usr/bin/env bash
# Generates every spike data set in parallel and waits for all of them.
cd "$(dirname "$0")"
export PYTHONIOENCODING=utf-8 PYTHONHASHSEED=0
(python gen.py data/pos_train_a.npz pos_train 1 1200 > data/log_pa.txt 2>&1; python gen.py data/pos_test_libri.npz pos_test_libri > data/log_ptl.txt 2>&1) &
(python gen.py data/pos_train_b.npz pos_train 2 1200 > data/log_pb.txt 2>&1; python gen.py data/pos_test_voices.npz pos_test_voices > data/log_ptv.txt 2>&1) &
(python gen.py data/conf_train.npz conf_train > data/log_ct.txt 2>&1; python gen.py data/conf_test.npz conf_test > data/log_cte.txt 2>&1) &
(python gen.py data/sent_train.npz sent_train 0 1500 > data/log_st.txt 2>&1) &
(python gen.py data/sent_test.npz sent_test > data/log_ste.txt 2>&1) &
wait
echo ALLDONE
