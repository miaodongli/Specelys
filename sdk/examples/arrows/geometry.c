#include <math.h>
#include <stdio.h>
#include <string.h>
int main(void) {
    FILE *f=fopen("input-0","r");
    if(!f) return 2;
    char operation[32];
    unsigned int n,iterations;
    if(fscanf(f,"%31s%u%u",operation,&n,&iterations)!=3||n==0||n>500||!iterations||iterations>300000000/n) return 3;
    double ax[500],ay[500],bx[500],by[500];
    for(unsigned int i=0;i<n;i++){
        if(fscanf(f,"%lf%lf%lf%lf",&ax[i],&ay[i],&bx[i],&by[i])!=4) return 4;
    }
    fclose(f);
    FILE *out=fopen("response.json","w");
    if(!out)return 5;
    if(strcmp(operation,"reverse")==0 && n==1){
        fprintf(out,"{\"from\":[%.17g,%.17g],\"to\":[%.17g,%.17g]}",bx[0],by[0],ax[0],ay[0]);
    }else if(strcmp(operation,"measure")==0){
        double last=0;
        for(unsigned int j=0;j<iterations;j++){
            double length=0;
            for(unsigned int i=0;i<n;i++)length+=hypot(bx[i]-ax[i],by[i]-ay[i]);
            if(j>0 && length!=last)return 6;
            last=length;
        }
        fprintf(out,"{\"total\":%.10g}",last);
    }else return 7;
    return fclose(out);
}
