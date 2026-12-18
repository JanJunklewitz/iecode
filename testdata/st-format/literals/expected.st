a := T#1s + t#2m3s;
b := 16#FF_00 + 2#1010 - 8#17;
c := INT#-5;
d := 1.5E-3 * -x;
CASE w OF
    word#16#0001: a();
    T#5s : b();
    1..5: c();
END_CASE
e := "wide $" end"; f := '$'';
g := DT#2020-01-01-12:00:00;
h := a >= b AND_THEN c <> d OR_ELSE NOT (e <= f);
i := x MOD y ** 2;
